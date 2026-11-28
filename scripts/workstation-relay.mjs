#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  executorStatus,
  isRequestId,
  openExecutor,
  readMessages,
  workstationProtocolVersion,
  workstationProviders,
  writeMessage,
} from "./workstation-local.mjs";

const runnerId = process.env.MOMENTUM_WORKSTATION_RUNNER_ID?.trim();
const fixture =
  process.env.MOMENTUM_RELAY_EXECUTION_MODE === "fixture" &&
  process.env.MOMENTUM_ALLOW_RELAY_FIXTURES === "1";
const once = process.argv.includes("--once");
const native =
  process.env.MOMENTUM_NATIVE_EXECUTION === "enabled" &&
  process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE === "1";
const stateDirectory = process.env.MOMENTUM_RELAY_STATE_DIR;
const stopping = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => stopping.abort());

const capabilities = ["read_library", "write_draft"];
const eventTypes = new Map([
  ["harness_started", "started"],
  ["harness_step", "step"],
  ["harness_finished", "finished"],
]);
const socketPath = (id) =>
  process.env[`${workstationProviders[id]?.envPrefix}_SOCKET`];

function executionFence(assignment) {
  const { requestId, runId, executionKey, leaseToken } = assignment;
  const fence = { requestId, runId, executionKey, leaseToken };
  if (!Object.values(fence).every(isRequestId))
    throw new Error("The workstation assignment fence was invalid.");
  return fence;
}

async function saveFence(journal, adapterId, fence) {
  const temporary = `${journal}.next`;
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify({ adapterId, ...fence }));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, journal);
  if (process.platform === "win32") return;
  const directory = await open(stateDirectory, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function proveStopped(adapterId) {
  const deadline = AbortSignal.timeout(4500);
  for (;;) {
    const status = await executorStatus(
      socketPath(adapterId),
      "status",
      deadline,
    );
    if (status.providerId !== adapterId || status.cleanupUncertain !== false)
      throw new Error("The workstation could not confirm cleanup.");
    if (status.activeRequestId === null) return;
    await delay(150, undefined, { signal: deadline });
  }
}

async function finishCleanup(post, journal, adapterId, fence) {
  await proveStopped(adapterId);
  await post({ action: "cleanup", ...fence }, false);
  await rm(journal, { force: true });
}

async function recover(post, journal) {
  let saved;
  try {
    const raw = readFileSync(journal);
    if (raw.length > 1024) throw new Error("Invalid workstation journal.");
    saved = JSON.parse(raw.toString("utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      // An interrupted rename can precede begin, in which case no process started.
      await rm(`${journal}.next`, { force: true });
      return;
    }
    throw error;
  }
  if (
    !Object.hasOwn(workstationProviders, saved.adapterId) ||
    !socketPath(saved.adapterId)
  )
    throw new Error("The workstation executor for recovery is unavailable.");
  await finishCleanup(post, journal, saved.adapterId, executionFence(saved));
}

async function nativeAdapters() {
  const candidates = await Promise.all(
    Object.entries(workstationProviders).map(async ([id, provider]) => {
      const path = socketPath(id);
      const version = process.env[`${provider.envPrefix}_CLI_VERSION`];
      if (!path || !version) return null;
      const status = await executorStatus(
        path,
        "probe",
        AbortSignal.timeout(3200),
      ).catch(() => null);
      const pinned =
        status?.id === id &&
        status.protocolVersion === workstationProtocolVersion &&
        status.version === version &&
        status.model === provider.model;
      if (!pinned) return null;
      if (status.available === true)
        return {
          id,
          model: provider.model,
          version,
          available: true,
          capabilities,
        };
      if (
        id === "cursor" &&
        status.available === false &&
        status.reasonCode === "sandbox"
      )
        return {
          id,
          model: provider.model,
          version,
          available: false,
          reasonCode: "sandbox",
          capabilities,
        };
      return null;
    }),
  );
  return candidates.filter(Boolean);
}

async function nativeExecution(post, assignment, journal) {
  const fence = executionFence(assignment);
  const { adapterId, model, runtimeVersion } = assignment;
  await saveFence(journal, adapterId, fence);
  const controller = new AbortController();
  const signal = AbortSignal.any([stopping.signal, controller.signal]);
  let renewing;
  try {
    await post({ action: "begin", ...fence });
    const socket = openExecutor(socketPath(adapterId), signal);
    try {
      await writeMessage(socket, {
        action: "run",
        requestId: fence.requestId,
        model,
        version: runtimeVersion,
        input: assignment.input,
      });
      renewing = (async () => {
        while (!signal.aborted) {
          await delay(2000, undefined, { signal });
          await post({ action: "renew", ...fence });
          await writeMessage(socket, { action: "renew" });
        }
      })().catch(() => controller.abort());

      let sequence = 0;
      let terminal;
      for await (const message of readMessages(socket)) {
        if (message.action === "event") {
          const type = eventTypes.get(message.type);
          if (!type || sequence > 255)
            throw new Error("Invalid workstation event.");
          await post({ action: "event", ...fence, sequence: sequence++, type });
        } else if (message.action === "result") {
          terminal = {
            status: "completed",
            artifactBody: message.body,
            nativeSessionId: message.nativeSessionId,
          };
          break;
        } else if (message.action === "failure") {
          terminal = {
            status: message.status === "blocked" ? "blocked" : "failed",
          };
          break;
        } else throw new Error("Invalid workstation response.");
      }
      signal.throwIfAborted();
      if (!terminal)
        throw new Error("The workstation executor did not return an outcome.");
      await proveStopped(adapterId);
      await post({ action: "result", ...fence, ...terminal });
      await rm(journal);
    } finally {
      socket.destroy();
    }
  } catch (error) {
    controller.abort();
    await finishCleanup(post, journal, adapterId, fence);
    throw error;
  } finally {
    controller.abort();
    await renewing;
  }
}

async function main() {
  if (process.argv.includes("--help")) {
    console.log(
      "Start the outbound Momentum relay using MOMENTUM_RUNNER_URL, MOMENTUM_WORKSTATION_RUNNER_ID and MOMENTUM_RUNNER_TOKEN_FILE.",
    );
    return;
  }
  const url = new URL(process.env.MOMENTUM_RUNNER_URL ?? "");
  const testTransport =
    process.env.MOMENTUM_ALLOW_RELAY_FIXTURES === "1" &&
    url.hostname === "127.0.0.1";
  const tokenPath = process.env.MOMENTUM_RUNNER_TOKEN_FILE;
  const token = tokenPath
    ? readFileSync(tokenPath, "utf8").trim()
    : testTransport
      ? process.env.MOMENTUM_WORKSTATION_RUNNER_TOKEN?.trim()
      : undefined;
  if (
    !runnerId ||
    !token ||
    token.length < 32 ||
    url.username ||
    url.password ||
    url.pathname !== "/api/runner/v1" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(testTransport && url.protocol === "http:"))
  )
    throw new Error(
      "Configure the enrolled workstation, token file, and trusted HTTPS relay endpoint.",
    );

  async function post(body, interruptible = true) {
    const deadline = AbortSignal.timeout(3000);
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: interruptible
        ? AbortSignal.any([stopping.signal, deadline])
        : deadline,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ runnerId, ...body }),
    });
    if (!response.ok)
      throw new Error(`The relay rejected the request (${response.status}).`);
    return response.json();
  }

  if (native && (!stateDirectory || fixture))
    throw new Error("The native relay needs an isolated state directory.");
  const journal = stateDirectory && join(stateDirectory, "active-lease.json");
  if (journal) await recover(post, journal);
  let adapters = [];
  let nextHeartbeat = 0;
  do {
    if (Date.now() >= nextHeartbeat) {
      adapters = fixture
        ? [
            {
              id: "fixture",
              model: "fixture/workstation",
              version: "fixture-1",
              available: true,
              capabilities,
            },
          ]
        : native
          ? await nativeAdapters()
          : [];
      await post({
        action: "heartbeat",
        name: "Momentum workstation",
        protocolVersion: workstationProtocolVersion,
        adapters,
      });
      nextHeartbeat = Date.now() + 3400;
    }
    const { assignment } = await post({ action: "poll" });
    if (assignment) {
      const fence = executionFence(assignment);
      if (
        native &&
        adapters.some(
          ({ id, model, version, available }) =>
            available &&
            id === assignment.adapterId &&
            model === assignment.model &&
            version === assignment.runtimeVersion,
        )
      ) {
        await nativeExecution(post, assignment, journal);
        nextHeartbeat = 0;
      } else {
        try {
          if (
            fixture &&
            assignment.adapterId === "fixture" &&
            assignment.model === "fixture/workstation" &&
            assignment.runtimeVersion === "fixture-1"
          ) {
            await post({ action: "renew", ...fence });
            await post({
              action: "event",
              ...fence,
              sequence: 0,
              type: "started",
            });
            await post({
              action: "event",
              ...fence,
              sequence: 1,
              type: "finished",
            });
            await post({
              action: "result",
              ...fence,
              status: "completed",
              artifactBody: "Simulated workstation draft.",
            });
          } else {
            await post({ action: "result", ...fence, status: "blocked" });
          }
        } catch {
          // This client has no model subprocess. Cleanup confirms its local work has stopped.
          await post({ action: "cleanup", ...fence }).catch(() => undefined);
          throw new Error("The workstation did not complete the dispatch.");
        }
      }
    }
    if (once) return;
    await delay(1000, undefined, { signal: stopping.signal });
  } while (!stopping.signal.aborted);
}

main().catch(() => {
  if (stopping.signal.aborted) return;
  console.error(
    "Workstation relay stopped. Check enrollment, certificate trust, and connection.",
  );
  process.exitCode = 1;
});
