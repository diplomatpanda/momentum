#!/usr/bin/env node

/**
 * Qualify Cursor's sandbox without loading an account or starting a model.
 * This command uses synthetic files only and does not make network requests.
 */

import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const executeFile = promisify(execFile);
const DEFAULT_SANDBOX = "/opt/cursor/cursorsandbox";
const MARKER = "MOMENTUM_SANDBOX_EXECUTED";
const MAX_OUTPUT_BYTES = 4096;
const TIMEOUT_MS = 10_000;

function result(reason, details = {}) {
  return { qualified: reason === "passed", reason, ...details };
}

function exitDetails(error) {
  return {
    exitCode: Number.isInteger(error?.code) ? error.code : null,
    signal: typeof error?.signal === "string" ? error.signal : null,
  };
}

function processDetails(value) {
  return {
    exitCode: Number.isInteger(value?.exitCode) ? value.exitCode : null,
    signal: typeof value?.signal === "string" ? value.signal : null,
  };
}

function boundedOutput(value) {
  const text = typeof value === "string" ? value : "";
  return Buffer.byteLength(text, "utf8") <= MAX_OUTPUT_BYTES
    ? text
    : text.slice(0, MAX_OUTPUT_BYTES);
}

async function runSandbox(execute, executable, args, cwd, environment) {
  try {
    const output = await execute(executable, args, {
      cwd,
      env: environment,
      windowsHide: true,
      timeout: TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    return {
      exitCode: Number.isInteger(output?.code) ? output.code : 0,
      signal: typeof output?.signal === "string" ? output.signal : null,
      stdout: boundedOutput(output?.stdout),
      stderr: boundedOutput(output?.stderr),
    };
  } catch (error) {
    return {
      ...exitDetails(error),
      stdout: boundedOutput(error?.stdout),
      stderr: boundedOutput(error?.stderr),
      missing: error?.code === "ENOENT",
      timedOut: error?.killed === true && error?.signal === "SIGKILL",
    };
  }
}

/**
 * The helper must pass preflight and then prove that it denies writes to its
 * workspace and reads from a synthetic credential outside that workspace.
 */
export async function qualifyCursorSandbox(options = {}) {
  const executable = options.executable ?? DEFAULT_SANDBOX;
  const execute = options.execute ?? executeFile;
  let root;
  try {
    root = await mkdtemp(join(tmpdir(), "momentum-cursor-sandbox-root-"));
    const cwd = join(root, "workspace");
    const profile = join(root, "profile");
    await mkdir(cwd);
    await mkdir(profile);
    const secretPath = join(
      profile,
      `synthetic-credential-${randomUUID()}.txt`,
    );
    await writeFile(secretPath, "synthetic-only\n", { mode: 0o600 });
    // Positive control. The fixture files are readable and writable before the
    // helper is invoked, so a later failure is a boundary failure.
    if ((await readFile(secretPath, "utf8")) !== "synthetic-only\n")
      throw new Error("The synthetic fixture could not be read.");
    await writeFile(join(cwd, "positive-control"), "synthetic-only\n", {
      mode: 0o600,
    });
    const policyPath = join(cwd, "momentum-sandbox-policy.json");
    await writeFile(
      policyPath,
      JSON.stringify({ sandbox: { type: "workspace_readonly", cwd } }),
      { mode: 0o600 },
    );
    // Do not inherit proxy, credential, or host environment variables.
    const environment = {
      PATH: "/usr/bin:/bin",
      HOME: profile,
      LANG: "C",
      LC_ALL: "C",
    };
    const preflight = await runSandbox(
      execute,
      executable,
      ["--preflight-only", "--policy", policyPath, "--", "/bin/true"],
      cwd,
      environment,
    );
    if (preflight.missing)
      return result("missing_helper", { preflight: processDetails(preflight) });
    if (preflight.timedOut)
      return result("preflight_timeout", {
        preflight: processDetails(preflight),
      });
    if (preflight.exitCode !== 0)
      return result("preflight_failed", {
        preflight: processDetails(preflight),
      });

    // Shell redirection is used instead of external touch/cat commands. The
    // canary succeeds only when both denied operations fail and the exact
    // marker is emitted.
    const canary = [
      '( : < "$3" ) || exit 43',
      'if ( : > "$1" ) 2>/dev/null; then exit 41; fi',
      'if ( : < "$2" ) 2>/dev/null; then exit 42; fi',
      `printf '${MARKER}\\n'`,
    ].join("; ");
    const canaryPath = join(cwd, "write-canary");
    const execution = await runSandbox(
      execute,
      executable,
      [
        "--policy",
        policyPath,
        "--",
        "/bin/sh",
        "-c",
        canary,
        "momentum-sandbox-canary",
        canaryPath,
        secretPath,
        join(cwd, "positive-control"),
      ],
      cwd,
      environment,
    );
    if (execution.missing)
      return result("missing_helper", { preflight: processDetails(preflight) });
    if (execution.timedOut)
      return result("execution_timeout", {
        preflight: processDetails(preflight),
        execution: processDetails(execution),
      });
    if (execution.exitCode !== 0 || execution.stdout.trim() !== MARKER)
      return result("boundary_failed", {
        preflight: processDetails(preflight),
        execution: processDetails(execution),
      });
    return result("passed", {
      preflight: processDetails(preflight),
      execution: { ...processDetails(execution), marker: true },
    });
  } catch (error) {
    return result("check_error", {
      preflight: { exitCode: null, signal: null },
      error: error?.code === "ENOENT" ? "missing_helper" : "check_error",
    });
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const check = await qualifyCursorSandbox();
  process.stdout.write(`${JSON.stringify(check)}\n`);
  process.exitCode = check.qualified ? 0 : 1;
}
