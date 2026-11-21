import { spawn as childSpawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { once } from "node:events";

import {
  codexEvents,
  CURSOR_CLI_MODEL,
  cursorEvents,
  CursorStreamError,
  verifyCodexThread,
} from "./native-events.mjs";

export const NATIVE_MAX_INPUT_BYTES = 65_536;
export const NATIVE_MAX_OUTPUT_BYTES = 65_536;
export const NATIVE_DEFAULT_TIMEOUT_MS = 120_000;
export const CODEX_MODEL = "gpt-6-luna";
export const CURSOR_MODEL = "grok-4.7";
export const CURSOR_SANDBOX_TIMEOUT_MS = 5_000;
export const PINNED_PROVIDER_VERSIONS = Object.freeze({
  ...JSON.parse(
    readFileSync(new URL("./native-versions.json", import.meta.url), "utf8"),
  ),
});

const PROVIDERS = Object.freeze({
  codex: Object.freeze({
    id: "codex",
    model: CODEX_MODEL,
    executable: "codex",
    versionEnv: "MOMENTUM_CODEX_CLI_VERSION",
  }),
  cursor: Object.freeze({
    id: "cursor",
    model: CURSOR_MODEL,
    executable: "agent",
    versionEnv: "MOMENTUM_CURSOR_CLI_VERSION",
  }),
});

function boundedLines(stream, onLine, onOverflow) {
  let buffer = "";
  const onData = (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const index = buffer.indexOf("\n");
      if (index < 0) {
        if (Buffer.byteLength(buffer, "utf8") > NATIVE_MAX_OUTPUT_BYTES)
          onOverflow();
        return;
      }
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (Buffer.byteLength(line, "utf8") > NATIVE_MAX_OUTPUT_BYTES) {
        onOverflow();
        return;
      }
      onLine(line);
    }
  };
  stream.on("data", onData);
  return () => stream.off("data", onData);
}

function providerFor(adapterId) {
  const provider = PROVIDERS[adapterId];
  if (!provider) throw new Error("The native provider is unsupported.");
  return provider;
}

function failClosed(options = {}) {
  const activation =
    options.activation ??
    (process.env.MOMENTUM_NATIVE_EXECUTION === "enabled" &&
    process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE === "1"
      ? "verified"
      : "disabled");
  if (activation !== "verified")
    throw new Error(
      "The native provider is unavailable until its runtime is verified.",
    );
  if (process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE !== "1")
    throw new Error("Native workstation execution is disabled.");
}

function requireBoundedText(value, label, maxBytes) {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`The native ${label} is empty.`);
  if (Buffer.byteLength(value, "utf8") > maxBytes)
    throw new Error(`The native ${label} exceeds its size limit.`);
  return value;
}

function requireInput(input) {
  const text = requireBoundedText(input, "prompt", NATIVE_MAX_INPUT_BYTES);
  return text;
}

function verifiedVersion(provider, options) {
  const version =
    options.version ??
    process.env[provider.versionEnv] ??
    PINNED_PROVIDER_VERSIONS[provider.id];
  if (!version || version.length > 128)
    throw new Error("The native provider version is not pinned.");
  if (options.expectedVersion && version !== options.expectedVersion)
    throw new Error("The native provider version changed.");
  return version;
}

export function providerVersion(adapterId) {
  const provider = providerFor(adapterId);
  return verifiedVersion(provider, {});
}

function sanitizedEnvironment(provider, options, profile) {
  const source = options.env ?? {};
  const environment = {
    PATH: source.PATH ?? process.env.PATH ?? "",
    HOME: profile,
    TMPDIR: "/tmp",
    TEMP: "/tmp",
    TMP: "/tmp",
    HTTPS_PROXY: source.HTTPS_PROXY ?? process.env.HTTPS_PROXY ?? "",
    HTTP_PROXY: source.HTTP_PROXY ?? process.env.HTTP_PROXY ?? "",
    ALL_PROXY: source.ALL_PROXY ?? process.env.ALL_PROXY ?? "",
    NO_PROXY: "",
  };
  if (provider.id === "codex") {
    environment.CODEX_HOME = profile;
  } else {
    environment.CURSOR_HOME = profile;
  }
  return environment;
}

function spawnProvider(provider, options, prompt = "") {
  const spawn = options.spawn ?? childSpawn;
  const command =
    options.executable ??
    process.env[`MOMENTUM_${provider.id.toUpperCase()}_BIN`] ??
    provider.executable;
  const commandName = command
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.cmd$/i, "");
  if (commandName !== provider.executable)
    throw new Error("The native provider command is not allowlisted.");
  const args =
    provider.id === "codex"
      ? [
          "app-server",
          "--stdio",
          "--strict-config",
          "--config",
          "features.shell_tool=false",
          "--config",
          'web_search="disabled"',
          "--config",
          'approval_policy="never"',
          "--config",
          'sandbox_mode="read-only"',
        ]
      : [
          "--print",
          "--trust",
          "--output-format",
          "stream-json",
          "--mode",
          "ask",
          "--sandbox",
          "enabled",
          "--model",
          CURSOR_CLI_MODEL,
          prompt,
        ];
  return spawn(command, args, {
    cwd: options.cwd,
    env: options.environment,
    stdio: [provider.id === "codex" ? "pipe" : "ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
}

function writeJsonLine(process, value) {
  const line = JSON.stringify(value);
  if (Buffer.byteLength(line, "utf8") > NATIVE_MAX_INPUT_BYTES)
    throw new Error("The native request exceeds its size limit.");
  process.stdin.write(`${line}\n`);
}

async function stopProcess(child) {
  if (!child) return true;
  if (child.exitCode !== null || child.signalCode != null)
    return processGroupGone(child.pid);
  const exited = once(child, "close").then(() => true);
  try {
    if (globalThis.process.platform !== "win32" && child.pid) {
      globalThis.process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch (error) {
    return error?.code === "ESRCH" && processGroupGone(child.pid);
  }
  const didExit = await waitForExit(exited, 2000);
  if (!didExit || !processGroupGone(child.pid)) {
    try {
      if (globalThis.process.platform !== "win32" && child.pid)
        globalThis.process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch (error) {
      return error?.code === "ESRCH" && processGroupGone(child.pid);
    }
    return (await waitForExit(exited, 2000)) && processGroupGone(child.pid);
  }
  return true;
}

function processGroupGone(pid) {
  if (globalThis.process.platform === "win32" || !pid) return true;
  try {
    globalThis.process.kill(-pid, 0);
    return false;
  } catch (error) {
    return error?.code === "ESRCH";
  }
}

function waitForExit(exited, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  return Promise.race([exited, timeout]).finally(() => clearTimeout(timer));
}

async function runCodex(process, prompt, options, onEvent) {
  const request = (method, id, params = {}) =>
    writeJsonLine(process, { method, id, params });
  let threadId;
  let turnId;
  let account;
  let parser;
  let initialized = false;
  let closed = false;
  let stderrBytes = 0;
  let pendingEvent = Promise.resolve();
  let closeOutput = () => {};
  const done = new Promise((resolve, reject) => {
    closeOutput = boundedLines(
      process.stdout,
      (line) => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          reject(new Error("The native event was not valid JSON."));
          stopProcess(process);
          return;
        }
        if (message.error) {
          reject(new Error("The native provider returned an error."));
          stopProcess(process);
          return;
        }
        try {
          if (message.id === 1) {
            if (!message.result?.account) {
              throw new Error(
                "Codex did not confirm an authenticated account.",
              );
            }
            account = message.result;
            request("thread/start", 2, {
              model: CODEX_MODEL,
              ephemeral: true,
              approvalPolicy: "never",
              sandbox: "read-only",
            });
            return;
          }
          if (message.id === 2 && message.result?.thread) {
            threadId = verifyCodexThread(account, message.result);
            options.signal?.throwIfAborted();
            request("turn/start", 3, {
              threadId,
              input: [{ type: "text", text: prompt, text_elements: [] }],
              model: CODEX_MODEL,
              serviceTierForTurn: "default",
              approvalPolicy: "never",
              sandboxPolicy: { type: "readOnly", networkAccess: false },
            });
            return;
          }
          if (
            !parser &&
            message.params?.threadId === threadId &&
            (message.params?.turn?.id || message.params?.turnId)
          ) {
            turnId = message.params.turn?.id ?? message.params.turnId;
            parser = codexEvents(threadId, turnId);
          }
          if (message.id === 3 && message.result?.turn?.id) {
            if (turnId && turnId !== message.result.turn.id)
              throw new Error("Codex changed the turn identifier.");
            turnId = message.result.turn.id;
            parser ??= codexEvents(threadId, turnId);
            return;
          }
          if (message.id === 0 && message.result) {
            if (initialized) return;
            initialized = true;
            writeJsonLine(process, { method: "initialized", params: {} });
            request("account/read", 1, { refreshToken: false });
            return;
          }
          const event = parser?.accept(message);
          if (event) pendingEvent = pendingEvent.then(() => onEvent?.(event));
          if (event?.type === "harness_finished") {
            closed = true;
            process.stdin.end();
            pendingEvent.then(
              () => resolve({ ...parser.result(), nativeSessionId: threadId }),
              reject,
            );
          }
        } catch (error) {
          reject(error);
          stopProcess(process);
        }
      },
      () => {
        reject(new Error("The native event exceeds its size limit."));
        void stopProcess(process);
      },
    );
    process.stderr.on("data", (chunk) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > NATIVE_MAX_OUTPUT_BYTES) {
        reject(
          new Error("The native diagnostic output exceeds its size limit."),
        );
        stopProcess(process);
      }
    });
    process.once("error", () =>
      reject(new Error("The native provider could not start.")),
    );
    process.once("close", (code) => {
      if (!closed)
        reject(
          new Error(
            `The native provider exited before completion (${code ?? "unknown"}).`,
          ),
        );
    });
  });
  writeJsonLine(process, {
    method: "initialize",
    id: 0,
    params: { clientInfo: { name: "momentum-workstation", version: "1" } },
  });
  return done.finally(() => closeOutput());
}

async function readProbeCommand(provider, args, options) {
  options.signal?.throwIfAborted();
  const command =
    options.executable ??
    process.env[`MOMENTUM_${provider.id.toUpperCase()}_BIN`] ??
    provider.executable;
  const commandName = command
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.cmd$/i, "");
  if (commandName !== provider.executable)
    throw new Error("The native provider command is not allowlisted.");
  const child = (options.spawn ?? childSpawn)(command, args, {
    cwd: options.cwd,
    env: options.environment,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: globalThis.process.platform !== "win32",
  });
  let stdout = "";
  const stderr = [];
  let stderrBytes = 0;
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString("utf8");
    if (Buffer.byteLength(stdout, "utf8") > NATIVE_MAX_OUTPUT_BYTES)
      void stopProcess(child);
  });
  child.stderr.on("data", (chunk) => {
    stderrBytes += chunk.byteLength;
    if (stderrBytes > NATIVE_MAX_OUTPUT_BYTES) void stopProcess(child);
    else if (provider.id === "cursor") stderr.push(chunk);
  });
  const timeout = setTimeout(
    () => void stopProcess(child),
    options.timeoutMs ?? 10_000,
  );
  const abort = () => void stopProcess(child);
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const [code, signal] = await once(child, "close");
    if (code !== 0) {
      if (provider.id === "cursor")
        throw new CursorRunError(
          "readiness",
          cursorAbortCategory(options.signal) ??
            cursorStderrCategory(stderr) ??
            "nonzero_exit",
          code,
          signal,
        );
      throw new Error("The native provider probe failed.");
    }
    requireBoundedText(stdout, "probe output", NATIVE_MAX_OUTPUT_BYTES);
    return stdout;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    await stopProcess(child);
  }
}

async function verifyCursorSandbox(options, cwd) {
  options.signal?.throwIfAborted();
  const command = "/opt/cursor/cursorsandbox";
  const policyPath = join(cwd, "momentum-sandbox-policy.json");
  let child;
  let timedOut = false;
  let cancelled = false;
  try {
    await writeFile(
      policyPath,
      JSON.stringify({ sandbox: { type: "workspace_readonly", cwd } }),
      { mode: 0o600 },
    );
    options.signal?.throwIfAborted();
    const spawn = options.spawn ?? childSpawn;
    child = spawn(
      command,
      ["--preflight-only", "--policy", policyPath, "--", "/bin/true"],
      {
        cwd,
        env: {
          HOME: cwd,
          PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
          TMPDIR: "/tmp",
          TEMP: "/tmp",
          TMP: "/tmp",
        },
        stdio: ["ignore", "ignore", "ignore"],
        windowsHide: true,
        detached: globalThis.process.platform !== "win32",
      },
    );
  } catch {
    await rm(policyPath, { force: true });
    throw new CursorRunError(
      "readiness",
      cursorAbortCategory(options.signal) ?? "sandbox",
      null,
      null,
    );
  }
  const timeout = setTimeout(() => {
    timedOut = true;
    void stopProcess(child);
  }, options.sandboxTimeoutMs ?? CURSOR_SANDBOX_TIMEOUT_MS);
  const abort = () => {
    cancelled = true;
    void stopProcess(child);
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const [code, signal] = await once(child, "close");
    if (timedOut || cancelled || code !== 0)
      throw new CursorRunError(
        "readiness",
        timedOut ? "timeout" : cancelled ? "cancelled" : "sandbox",
        code,
        signal,
      );
  } catch (error) {
    if (error instanceof CursorRunError) throw error;
    throw new CursorRunError(
      "readiness",
      cursorAbortCategory(options.signal) ?? "sandbox",
      child.exitCode,
      child.signalCode,
    );
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    await stopProcess(child);
    await rm(policyPath, { force: true });
  }
}

async function verifyExecutableVersion(provider, options, expected) {
  const output = await readProbeCommand(provider, ["--version"], options);
  const actual = output.trim().split(/\s+/).at(-1);
  if (actual !== expected)
    throw new Error("The native provider executable version is not pinned.");
  return actual;
}

async function ensureCursorConfig(cwd) {
  const config = readFileSync(
    new URL("./native-cursor-config.json", import.meta.url),
    "utf8",
  );
  const directory = join(cwd, ".cursor");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, "cli.json"), config, { mode: 0o600 });
}

function hasRemainingAllowance(bucket) {
  return typeof bucket?.usedPercent === "number" && bucket.usedPercent < 100;
}

async function probeCodex(options) {
  options.signal?.throwIfAborted();
  const child = spawnProvider(PROVIDERS.codex, options);
  let closeOutput = () => {};
  const timeout = setTimeout(
    () => void stopProcess(child),
    options.timeoutMs ?? 10_000,
  );
  const abort = () => void stopProcess(child);
  options.signal?.addEventListener("abort", abort, { once: true });
  const result = await new Promise((resolve, reject) => {
    const values = new Map();
    let initialized = false;
    const finish = () => {
      const account = values.get(1)?.account;
      const models = values.get(3)?.data ?? values.get(3)?.models ?? [];
      const limits = values.get(2)?.rateLimits;
      const accountOk = account?.type === "chatgpt";
      const modelOk =
        Array.isArray(models) &&
        models.some(
          (item) => item?.id === CODEX_MODEL || item?.model === CODEX_MODEL,
        );
      const allowanceOk = Boolean(
        limits &&
        !limits.rateLimitReachedType &&
        hasRemainingAllowance(limits.primary) &&
        (!limits.secondary || hasRemainingAllowance(limits.secondary)) &&
        options.allowanceGate === true,
      );
      resolve({
        available: accountOk && modelOk && allowanceOk,
        accountOk,
        modelOk,
        allowanceOk,
      });
    };
    closeOutput = boundedLines(
      child.stdout,
      (line) => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return reject(
            new Error("The native probe event was not valid JSON."),
          );
        }
        if (message.error && [0, 1, 2, 3].includes(message.id))
          return reject(
            new Error("The native provider probe returned an error."),
          );
        if (message.id === 0 && message.result && !initialized) {
          initialized = true;
          writeJsonLine(child, { method: "initialized", params: {} });
          writeJsonLine(child, {
            method: "account/read",
            id: 1,
            params: { refreshToken: false },
          });
          writeJsonLine(child, {
            method: "account/rateLimits/read",
            id: 2,
            params: {},
          });
          writeJsonLine(child, { method: "model/list", id: 3, params: {} });
        } else if ([1, 2, 3].includes(message.id)) {
          values.set(message.id, message.result);
          if (values.size === 3) finish();
        }
      },
      () => reject(new Error("The native probe event exceeds its size limit.")),
    );
    child.once("error", () =>
      reject(new Error("The native provider probe could not start.")),
    );
    child.once("close", (code) => {
      if (values.size !== 3)
        reject(
          new Error(
            `The native provider probe exited before verification (${code ?? "unknown"}).`,
          ),
        );
    });
    writeJsonLine(child, {
      method: "initialize",
      id: 0,
      params: {
        clientInfo: { name: "momentum-workstation-probe", version: "1" },
      },
    });
  }).finally(async () => {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    closeOutput();
    child.stdin.end();
    await stopProcess(child);
  });
  return result;
}

async function probeCursor(options) {
  const status = await readProbeCommand(PROVIDERS.cursor, ["status"], options);
  const statusLower = status.toLowerCase();
  const accountOk =
    /\b(logged[ -]in|signed[ -]in|authenticated)\b/.test(statusLower) &&
    !/not (logged|signed|authenticated)|unauthenticated|api[ -]?key|auth[ -]?token|error/.test(
      statusLower,
    );
  if (!accountOk) throw new CursorRunError("readiness", "signin", 0, null);
  const models = await readProbeCommand(PROVIDERS.cursor, ["models"], options);
  const modelOk = models.split(/[^\w.-]+/).includes(CURSOR_CLI_MODEL);
  if (!modelOk)
    throw new CursorRunError("readiness", "model_mismatch", 0, null);
  return {
    available: accountOk && modelOk && options.allowanceGate === true,
    accountOk,
    modelOk,
    allowanceOk: options.allowanceGate === true,
  };
}

function cursorAbortCategory(signal) {
  if (signal?.aborted)
    return signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled";
}

function cursorStderrCategory(chunks) {
  const text = Buffer.concat(chunks).toString("utf8");
  if (/workspace trust required/i.test(text)) return "workspace_trust";
  if (
    /ENOENT[^\r\n]{0,130}mkdir[^\r\n]{0,130}\.cursor[\\/]projects/i.test(text)
  )
    return "workspace_state";
  if (
    /err_access_denied|proxy[^\r\n]{0,100}(?:403|407)|(?:403|407)[^\r\n]{0,100}proxy/i.test(
      text,
    )
  )
    return "proxy_denied";
  if (
    /err_cannot_forward|econnrefused|econnreset|enotfound|eai_again|etimedout|tls handshake|connection (?:refused|reset|timed out)|failed to (?:connect|reach)/i.test(
      text,
    )
  )
    return "connectivity";
  if (
    /not authenticated|unauthenticated|unauthorized|please log in|invalid (?:access|auth) token|\b401\b/i.test(
      text,
    )
  )
    return "signin";
  if (
    /quota|rate limit|usage limit|insufficient credit|billing|\b429\b/i.test(
      text,
    )
  )
    return "quota";
  if (
    /unknown model|invalid model|model[^\r\n]{0,100}not (?:found|available|supported)/i.test(
      text,
    )
  )
    return "model_mismatch";
  if (
    /sandbox[^\r\n]{0,100}(?:failed|error|unavailable|unsupported)|(?:failed|error)[^\r\n]{0,100}sandbox|bwrap:|bubblewrap:/i.test(
      text,
    )
  )
    return "sandbox";
}

class CursorRunError extends Error {
  constructor(phase, category, exitCode, signal) {
    super("Cursor stopped without a verified draft.");
    this.diagnostic = { phase, category, exitCode, signal };
  }
}

async function runCursor(child, options) {
  const parser = cursorEvents();
  const stderr = [];
  let stderrBytes = 0;
  let pendingEvent = Promise.resolve();
  let phase = "startup";
  let failure;
  let finished;
  let closed = false;
  const fail = (category) => {
    if (failure) return;
    failure = category;
    if (!closed) void stopProcess(child).catch(() => undefined);
  };
  const onStderr = (chunk) => {
    stderrBytes += chunk.byteLength;
    if (stderrBytes > NATIVE_MAX_OUTPUT_BYTES) fail("output_limit");
    else stderr.push(chunk);
  };
  const done = new Promise((resolve) => {
    child.once("error", () => {
      failure ??= "spawn";
    });
    child.once("close", (code, signal) => {
      closed = true;
      resolve({ code, signal });
    });
  });
  const closeOutput = boundedLines(
    child.stdout,
    (line) => {
      if (failure) return;
      try {
        const message = JSON.parse(line);
        if (!message || typeof message.type !== "string")
          return fail("stream_protocol");
        const event = parser.accept(message);
        if (event?.type === "harness_finished") {
          phase = "exit";
          finished = event;
        } else if (event) {
          phase = "stream";
          pendingEvent = pendingEvent
            .then(() => options.onEvent?.(event))
            .catch(() =>
              fail(cursorAbortCategory(options.signal) ?? "event_delivery"),
            );
        }
      } catch (error) {
        fail(
          error instanceof CursorStreamError
            ? error.category
            : "stream_protocol",
        );
      }
    },
    () => fail("output_limit"),
  );
  child.stderr.on("data", onStderr);
  const abort = () => fail(cursorAbortCategory(options.signal));
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  const timeout = setTimeout(
    () => fail("timeout"),
    options.timeoutMs ?? NATIVE_DEFAULT_TIMEOUT_MS,
  );
  try {
    const { code, signal } = await done;
    await pendingEvent;
    const cancelled = cursorAbortCategory(options.signal);
    if (failure || cancelled || code !== 0 || !finished) {
      throw new CursorRunError(
        phase,
        failure ??
          cancelled ??
          cursorStderrCategory(stderr) ??
          (code === 0 ? "missing_result" : "nonzero_exit"),
        code,
        signal,
      );
    }
    const result = parser.result(code);
    try {
      await options.onEvent?.(finished);
    } catch {
      throw new CursorRunError(
        phase,
        cursorAbortCategory(options.signal) ?? "event_delivery",
        code,
        signal,
      );
    }
    return { body: result.body, nativeSessionId: result.sessionId };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    closeOutput();
    child.stderr.off("data", onStderr);
  }
}

export async function runProvider(adapterId, input, options = {}) {
  options.signal?.throwIfAborted();
  failClosed(options);
  const provider = providerFor(adapterId);
  verifiedVersion(provider, options);
  const prompt = requireInput(input);
  if (adapterId === "cursor" && options.cwd != null)
    throw new Error("Cursor requires a fresh Momentum workspace.");
  const profile =
    options.profile ??
    process.env[`MOMENTUM_${adapterId.toUpperCase()}_PROFILE`];
  if (!profile || !isAbsolute(profile))
    throw new Error("The native provider profile is not configured.");
  const cwd =
    options.cwd ?? (await mkdtemp(join(tmpdir(), "momentum-native-")));
  if (!isAbsolute(cwd))
    throw new Error("The native provider working directory is not absolute.");
  const ownedCwd = !options.cwd;
  const environment = sanitizedEnvironment(provider, options, profile);
  let child;
  let timeout;
  let abort;
  let diagnosticPhase = "readiness";
  const readinessDeadline = AbortSignal.timeout(25_000);
  const readinessSignal = options.signal
    ? AbortSignal.any([options.signal, readinessDeadline])
    : readinessDeadline;
  try {
    if (provider.id === "cursor") await ensureCursorConfig(cwd);
    const ready = await probeProvider(adapterId, {
      ...options,
      signal: readinessSignal,
      timeoutMs: 25_000,
      profile,
      cwd,
      environment,
      allowanceGate:
        options.allowanceGate ??
        process.env.MOMENTUM_NATIVE_ALLOWANCE_GATE === "1",
    });
    if (!ready.available)
      throw new Error("The native provider readiness gate is closed.");
    options.signal?.throwIfAborted();
    diagnosticPhase = "startup";
    child = spawnProvider(provider, { ...options, cwd, environment }, prompt);
    if (provider.id === "cursor") return await runCursor(child, options);
    timeout = setTimeout(
      () => void stopProcess(child),
      options.timeoutMs ?? NATIVE_DEFAULT_TIMEOUT_MS,
    );
    abort = () => void stopProcess(child);
    options.signal?.addEventListener("abort", abort, { once: true });
    return await runCodex(child, prompt, options, options.onEvent);
  } catch (error) {
    if (provider.id === "cursor") {
      const phaseSignal =
        diagnosticPhase === "readiness" ? readinessSignal : options.signal;
      options.onDiagnostic?.(
        error instanceof CursorRunError
          ? error.diagnostic
          : {
              phase: diagnosticPhase,
              category:
                cursorAbortCategory(phaseSignal) ??
                (diagnosticPhase === "readiness"
                  ? "readiness_failed"
                  : "spawn"),
              exitCode: null,
              signal: null,
            },
      );
    }
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
    if (abort) options.signal?.removeEventListener("abort", abort);
    const cleaned = child ? await stopProcess(child) : true;
    if (child && !cleaned) {
      if (provider.id === "cursor")
        options.onDiagnostic?.({
          phase: "cleanup",
          category: "cleanup_unconfirmed",
          exitCode: child.exitCode,
          signal: child.signalCode,
        });
      const error = new Error(
        "The native provider process did not confirm cleanup.",
      );
      error.cleanupUnconfirmed = true;
      throw error;
    }
    if (ownedCwd) await rm(cwd, { recursive: true, force: true });
  }
}

export async function probeProvider(adapterId, options = {}) {
  options.signal?.throwIfAborted();
  failClosed(options);
  const provider = providerFor(adapterId);
  const version = verifiedVersion(provider, options);
  if (typeof options.probe === "function") {
    const result = await options.probe({
      adapterId,
      model: provider.model,
      version,
    });
    if (
      !result?.available ||
      result.model !== provider.model ||
      result.version !== version
    )
      throw new Error(
        "The native provider probe did not verify the pinned runtime.",
      );
    return { available: true, adapterId, model: provider.model, version };
  }
  const profile =
    options.profile ??
    process.env[`MOMENTUM_${adapterId.toUpperCase()}_PROFILE`];
  if (!profile || !isAbsolute(profile))
    throw new Error("The native provider profile is not configured.");
  const cwd =
    options.cwd ?? (await mkdtemp(join(tmpdir(), "momentum-native-probe-")));
  const environment =
    options.environment ?? sanitizedEnvironment(provider, options, profile);
  const allowanceGate =
    options.allowanceGate ?? process.env.MOMENTUM_NATIVE_ALLOWANCE_GATE === "1";
  let result;
  try {
    if (provider.id === "cursor") {
      try {
        await verifyCursorSandbox(options, cwd);
      } catch (error) {
        if (
          error instanceof CursorRunError &&
          error.diagnostic.category !== "cancelled"
        ) {
          error.code = "cursor_sandbox_unavailable";
          error.status = "blocked";
        }
        throw error;
      }
    }
    if (provider.id === "codex") {
      const expectedPolicy = readFileSync(
        new URL("./native-codex-config.toml", import.meta.url),
      );
      const mountedPolicy = readFileSync(join(profile, "config.toml"));
      if (!mountedPolicy.equals(expectedPolicy))
        throw new Error(
          "The Codex profile policy is unavailable or has changed.",
        );
    }
    await verifyExecutableVersion(
      provider,
      { ...options, cwd, environment },
      version,
    );
    if (provider.id === "cursor" && !options.cwd) await ensureCursorConfig(cwd);
    result =
      provider.id === "codex"
        ? await probeCodex({
            ...options,
            cwd,
            profile,
            environment,
            allowanceGate,
          })
        : await probeCursor({
            ...options,
            cwd,
            profile,
            environment,
            allowanceGate,
          });
  } finally {
    if (!options.cwd) await rm(cwd, { recursive: true, force: true });
  }
  if (
    !result?.available ||
    result.accountOk !== true ||
    result.modelOk !== true ||
    result.allowanceOk !== true
  )
    return {
      available: false,
      adapterId,
      model: provider.model,
      version,
      reason: "Native readiness checks are incomplete.",
    };
  return { available: true, adapterId, model: provider.model, version };
}

export function providerDescriptor(adapterId) {
  const provider = providerFor(adapterId);
  return {
    id: provider.id,
    model: provider.model,
    executable: provider.executable,
  };
}
