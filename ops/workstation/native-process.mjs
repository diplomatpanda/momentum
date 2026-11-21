import { spawn as childSpawn } from "node:child_process";
import { createInterface } from "node:readline";

import {
  codexEvents,
  cursorEvents,
  verifyCodexThread,
} from "./native-events.mjs";

export const NATIVE_MAX_INPUT_BYTES = 65_536;
export const NATIVE_MAX_OUTPUT_BYTES = 65_536;
export const NATIVE_DEFAULT_TIMEOUT_MS = 120_000;
export const CODEX_MODEL = "gpt-6-luna";
export const CURSOR_MODEL = "grok-4.7";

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

function providerFor(adapterId) {
  const provider = PROVIDERS[adapterId];
  if (!provider) throw new Error("The native provider is unsupported.");
  return provider;
}

function failClosed(options = {}) {
  if (options.activation !== "verified")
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
  const version = options.version ?? process.env[provider.versionEnv];
  if (!version || version.length > 128)
    throw new Error("The native provider version is not pinned.");
  if (options.expectedVersion && version !== options.expectedVersion)
    throw new Error("The native provider version changed.");
  return version;
}

function spawnProvider(provider, options, prompt = "") {
  const spawn = options.spawn ?? childSpawn;
  const command = options.executable ?? provider.executable;
  if (command !== provider.executable)
    throw new Error("The native provider command is not allowlisted.");
  const args =
    provider.id === "codex"
      ? ["app-server", "--stdio", "--strict-config", "--disable", "web_search"]
      : [
          "--print",
          "--output-format",
          "stream-json",
          "--mode",
          "ask",
          "--model",
          CURSOR_MODEL,
          prompt,
        ];
  return spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

function writeJsonLine(process, value) {
  const line = JSON.stringify(value);
  if (Buffer.byteLength(line, "utf8") > NATIVE_MAX_INPUT_BYTES)
    throw new Error("The native request exceeds its size limit.");
  process.stdin.write(`${line}\n`);
}

function stopProcess(process) {
  if (!process || process.exitCode !== null) return;
  process.kill("SIGTERM");
  setTimeout(() => {
    if (process.exitCode === null) process.kill("SIGKILL");
  }, 2000).unref();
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
  const output = createInterface({ input: process.stdout });
  const done = new Promise((resolve, reject) => {
    output.on("line", (line) => {
      if (Buffer.byteLength(line, "utf8") > NATIVE_MAX_OUTPUT_BYTES) {
        reject(new Error("The native event exceeds its size limit."));
        stopProcess(process);
        return;
      }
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
            throw new Error("Codex did not confirm an authenticated account.");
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
          request("turn/start", 3, {
            threadId,
            input: [{ type: "text", text: prompt }],
            model: CODEX_MODEL,
            approvalPolicy: "never",
            sandboxPolicy: { type: "readOnly", networkAccess: false },
          });
          return;
        }
        if (message.id === 3 && message.result?.turn?.id) {
          turnId = message.result.turn.id;
          parser = codexEvents(threadId, turnId);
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
        if (event) onEvent?.(event);
        if (event?.type === "harness_finished") {
          closed = true;
          process.stdin.end();
          resolve({ ...parser.result(), nativeSessionId: threadId });
        }
      } catch (error) {
        reject(error);
        stopProcess(process);
      }
    });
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
  return done.finally(() => output.close());
}

async function runCursor(process, prompt, options, onEvent) {
  const parser = cursorEvents();
  let stderrBytes = 0;
  const output = createInterface({ input: process.stdout });
  const done = new Promise((resolve, reject) => {
    output.on("line", (line) => {
      if (Buffer.byteLength(line, "utf8") > NATIVE_MAX_OUTPUT_BYTES) {
        reject(new Error("The native event exceeds its size limit."));
        stopProcess(process);
        return;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        reject(new Error("The native event was not valid JSON."));
        stopProcess(process);
        return;
      }
      try {
        const event = parser.accept(message);
        if (event) onEvent?.(event);
        if (event?.type === "harness_finished") {
          process.stdin.end();
          resolve({ ...parser.result(0) });
        }
      } catch (error) {
        reject(error);
        stopProcess(process);
      }
    });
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
      if (code !== 0)
        reject(
          new Error("The native provider exited without a verified result."),
        );
    });
  });
  return done.finally(() => output.close());
}

export async function runProvider(adapterId, input, options = {}) {
  failClosed(options);
  const provider = providerFor(adapterId);
  verifiedVersion(provider, options);
  const prompt = requireInput(input);
  const process = spawnProvider(provider, options, prompt);
  const timeout = setTimeout(
    () => stopProcess(process),
    options.timeoutMs ?? NATIVE_DEFAULT_TIMEOUT_MS,
  );
  const abort = () => stopProcess(process);
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    return provider.id === "codex"
      ? await runCodex(process, prompt, options, options.onEvent)
      : await runCursor(process, prompt, options, options.onEvent);
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    stopProcess(process);
  }
}

export async function probeProvider(adapterId, options = {}) {
  failClosed(options);
  const provider = providerFor(adapterId);
  const version = verifiedVersion(provider, options);
  if (typeof options.probe !== "function")
    throw new Error(
      "A provider probe must be supplied by the verified runner.",
    );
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

export function providerDescriptor(adapterId) {
  const provider = providerFor(adapterId);
  return {
    id: provider.id,
    model: provider.model,
    executable: provider.executable,
  };
}
