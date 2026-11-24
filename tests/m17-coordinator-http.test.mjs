import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { createJiti } = await import("jiti");
const jiti = createJiti(fileURLToPath(import.meta.url), {
  interopDefault: false,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});
const {
  COORDINATOR_HTTP_SCHEMA_MARKER,
  coordinatorHttpHandlers,
  createCoordinatorHttpHandlers,
} = await jiti.import("../lib/coordinator-http.ts");

const runId = "10000000-0000-4000-8000-0000000000aa";
const requestId = "10000000-0000-4000-8000-0000000000ab";
const selectedItemId = "10000000-0000-4000-8000-0000000000ac";
const checksum = "a".repeat(64);

function sameOriginRequest(path, body) {
  return new Request(`http://momentum.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: "momentum.test",
      origin: "http://momentum.test",
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify(body),
  });
}

function review() {
  return {
    run: {
      id: runId,
      requestId: "10000000-0000-4000-8000-0000000000ad",
      status: "completed",
      reviewState: "pending",
      version: 2,
      scenario: "draft",
      adapterId: "mock",
      createdAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
    },
    request: {
      id: "10000000-0000-4000-8000-0000000000ae",
      requestId: "10000000-0000-4000-8000-0000000000af",
      question: "Prepare a small plan",
      scope: {
        goal: "Prepare a small plan",
        sourceRefs: [],
        proposalVersion: 1,
        immutableArtifactChecksum: checksum,
        selectionFingerprint: checksum,
        fixtureRevision: "m17-coordinator-fixture-v1",
        destination: "mock",
      },
    },
    selection: {
      proposalVersion: 1,
      immutableArtifactChecksum: checksum,
      selectionFingerprint: checksum,
      sourceRefs: [],
    },
    artifact: { body: "{proposal}", checksum },
    events: [],
  };
}

test("default coordinator HTTP surface is unavailable and does not connect", async () => {
  const previousEnabled = process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP;
  const previousMarker = process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER;
  delete process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP;
  delete process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER;
  try {
    const response = await coordinatorHttpHandlers.get(
      new Request(`http://momentum.test/api/movement/coordinator/${runId}`),
      runId,
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "Workspace unavailable. Try again in a moment.",
    });
  } finally {
    if (previousEnabled === undefined)
      delete process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP;
    else process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP = previousEnabled;
    if (previousMarker === undefined)
      delete process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER;
    else process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER = previousMarker;
  }
});

test("active synthetic review separates same-origin accept/apply and replays", async () => {
  let accepted = false;
  let applied = false;
  const dependencies = {
    read: async () => review(),
    accept: async (input) => {
      assert.equal(input.runId, runId);
      if (accepted)
        return {
          created: false,
          proof: {
            ...input,
            acceptedVersion: 3,
            approvalFingerprint: checksum,
            eventSequence: 3,
          },
        };
      accepted = true;
      return {
        created: true,
        proof: {
          ...input,
          acceptedVersion: 3,
          approvalFingerprint: checksum,
          eventSequence: 3,
        },
      };
    },
    apply: async (input) => {
      assert.equal(input.runId, runId);
      if (applied)
        return {
          created: false,
          result: { requestId: input.requestId, runId: input.runId, items: [] },
        };
      applied = true;
      return {
        created: true,
        result: { requestId: input.requestId, runId: input.runId, items: [] },
      };
    },
  };
  const handlers = createCoordinatorHttpHandlers(dependencies);
  const activeBody = {
    requestId,
    expectedVersion: 2,
    proposalVersion: 1,
    immutableArtifactChecksum: checksum,
    selectionFingerprint: checksum,
    selectedItemIds: [selectedItemId],
  };

  const view = await handlers.get(
    new Request(`http://momentum.test/api/movement/coordinator/${runId}`),
    runId,
  );
  assert.equal(view.status, 200);
  assert.equal((await view.json()).events, undefined);

  const crossOrigin = await handlers.accept(
    new Request(
      `http://momentum.test/api/movement/coordinator/${runId}/accept`,
      {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify(activeBody),
      },
    ),
    runId,
  );
  assert.equal(crossOrigin.status, 403);

  const acceptedResponse = await handlers.accept(
    sameOriginRequest(`/api/movement/coordinator/${runId}/accept`, activeBody),
    runId,
  );
  assert.equal(acceptedResponse.status, 201);
  assert.equal((await acceptedResponse.json()).created, true);
  const acceptedReplay = await handlers.accept(
    sameOriginRequest(`/api/movement/coordinator/${runId}/accept`, activeBody),
    runId,
  );
  assert.equal(acceptedReplay.status, 200);
  assert.equal((await acceptedReplay.json()).created, false);

  const applyBody = { requestId: "10000000-0000-4000-8000-0000000000b0" };
  const appliedResponse = await handlers.apply(
    sameOriginRequest(`/api/movement/coordinator/${runId}/apply`, applyBody),
    runId,
  );
  assert.equal(appliedResponse.status, 201);
  assert.equal((await appliedResponse.json()).created, true);
  const appliedReplay = await handlers.apply(
    sameOriginRequest(`/api/movement/coordinator/${runId}/apply`, applyBody),
    runId,
  );
  assert.equal(appliedReplay.status, 200);
  assert.equal((await appliedReplay.json()).created, false);

  const staleHandlers = createCoordinatorHttpHandlers({
    ...dependencies,
    apply: async () => {
      const error = new Error("Coordinator target changed.");
      error.name = "CoordinatorApplyError";
      error.reason = "stale";
      throw error;
    },
  });
  const stale = await staleHandlers.apply(
    sameOriginRequest(`/api/movement/coordinator/${runId}/apply`, {
      requestId: "10000000-0000-4000-8000-0000000000b1",
    }),
    runId,
  );
  assert.equal(stale.status, 409);
});

test("held marker remains explicit configuration, not a default", () => {
  assert.equal(COORDINATOR_HTTP_SCHEMA_MARKER, "held-0033-0034");
});
