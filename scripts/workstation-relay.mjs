#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const runnerId = process.env.MOMENTUM_WORKSTATION_RUNNER_ID?.trim();
const fixture =
  process.env.MOMENTUM_RELAY_EXECUTION_MODE === "fixture" &&
  process.env.MOMENTUM_ALLOW_RELAY_FIXTURES === "1";
const once = process.argv.includes("--once");
const stopping = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => stopping.abort());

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

  async function post(body) {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(3000)]),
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

  await post({
    action: "heartbeat",
    name: "Momentum workstation",
    protocolVersion: "1",
    adapters: fixture
      ? [
          {
            id: "fixture",
            model: "fixture/workstation",
            version: "fixture-1",
            available: true,
            capabilities: ["read_library", "write_draft"],
          },
        ]
      : [],
  });
  do {
    const { assignment } = await post({ action: "poll" });
    if (assignment) {
      const { requestId, runId, executionKey, leaseToken } = assignment;
      const fence = { requestId, runId, executionKey, leaseToken };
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
