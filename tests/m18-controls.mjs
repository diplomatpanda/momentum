import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createDisposableDatabase } from "./disposable-database.mjs";
import {
  CODEX_HARNESS,
  CODEX_WORKSTATION_MODEL,
} from "../worker-dist/lib/harness.js";
import { WORKSTATION_RELAY_PROTOCOL } from "../worker-dist/lib/workstation-relay.js";
import {
  appendWorkstationEvent,
  beginWorkstationExecution,
  claimWorkstationRequest,
  finishWorkstationRequest,
  registerWorkstation,
} from "../worker-dist/lib/workstation-store.js";
import {
  M18_FIXTURES,
  createM18ComparableReport,
  deriveRunProvenance,
  m18ExecutionInput,
} from "../worker-dist/worker/evaluation-fixtures.js";
import { HarnessRegistry } from "../worker-dist/worker/adapters/registry.js";
import { MockAdapter } from "../worker-dist/worker/adapters/mock.js";
import { OpenCodeAdapter } from "../worker-dist/worker/adapters/opencode.js";
import { WorkstationAdapter } from "../worker-dist/worker/adapters/workstation.js";
import { createWorker } from "../worker-dist/worker/engine.js";

const CODEX_RUNNER_ID = "m18-controls-runner";
const CODEX_VERSION = "fixture-1";
const CODEX_MODEL = CODEX_WORKSTATION_MODEL;
const REPEATS = 2;

class CapturingMockAdapter extends MockAdapter {
  constructor(calls) {
    super();
    this.calls = calls;
  }

  async execute(session, input, control) {
    this.calls.push(input);
    return super.execute(session, input, control);
  }
}

function dbFixture(fixture) {
  const items = fixture.sourceSnapshots.map((item) => ({
    ...item,
    id: randomUUID(),
  }));
  return {
    ...fixture,
    sourceSnapshots: items,
    scope: { ...fixture.scope, items },
  };
}

async function seedSources(sql, fixture) {
  for (const item of fixture.sourceSnapshots)
    await sql`INSERT INTO content_items
      (id,request_id,kind,title,body,captured_at,created_at,updated_at)
      VALUES(${item.id},${randomUUID()},'Note',${item.title},${item.body},now(),now(),now())`;
}

async function seedRun(sql, agentId, fixture, adapterId, model, version) {
  const questId = randomUUID();
  const runId = randomUUID();
  const nextStep = adapterId === "mock" ? 1 : 0;
  const input = m18ExecutionInput(fixture, runId);
  await sql`INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
    VALUES(${questId},${randomUUID()},${fixture.title},'in_progress',now(),now())`;
  for (const item of fixture.sourceSnapshots)
    await sql`INSERT INTO quest_library_items(quest_id,item_id,created_at)
      VALUES(${questId},${item.id},now())`;
  await sql`INSERT INTO agent_runs
    (id,quest_id,agent_id,request_id,scenario,status,scope,adapter_id,model,harness_version,next_step,next_step_at)
    VALUES(${runId},${questId},${agentId},${randomUUID()},'draft','queued',${sql.json(input.scope)},
      ${adapterId},${model},${version},${nextStep},now())`;
  return { questId, runId, input };
}

async function waitFor(sql, runId, predicate) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    const [row] = await sql`SELECT * FROM agent_runs WHERE id=${runId}`;
    if (row && predicate(row)) return row;
    await delay(50);
  }
  const [last] = await sql`
    SELECT status,error_message FROM agent_runs WHERE id=${runId}`;
  assert.fail(`run did not settle: ${JSON.stringify(last)}`);
}

async function waitForDispatch(sql) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    const dispatch = await claimWorkstationRequest(sql, CODEX_RUNNER_ID);
    if (dispatch) return dispatch;
    await delay(50);
  }
  assert.fail("The Codex fixture runner did not receive a dispatch.");
}

async function fakeOpenCodeWire() {
  let sessionCount = 0;
  const sessions = new Map();
  const messages = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : null;
    response.setHeader("content-type", "application/json");
    if (request.url === "/global/health")
      return response.end(JSON.stringify({ healthy: true, version: "1.19.3" }));
    if (request.url === "/agent")
      return response.end(
        JSON.stringify([
          {
            name: "momentum",
            permission: [{ permission: "*", pattern: "*", action: "deny" }],
          },
        ]),
      );
    if (request.url === "/config/providers")
      return response.end(
        JSON.stringify({
          providers: [
            {
              id: "momentum",
              models: { draft: {} },
              options: { baseURL: "http://momentum-model:8080/v1" },
            },
          ],
          default: {},
        }),
      );
    if (request.url === "/session" && request.method === "POST") {
      const id = `ses_m18_${++sessionCount}`;
      sessions.set(id, { aborted: false });
      return response.end(
        JSON.stringify({
          id,
          permission: [{ permission: "*", pattern: "*", action: "deny" }],
        }),
      );
    }
    const message = request.url?.match(/^\/session\/([^/]+)\/message$/);
    if (message) {
      const id = decodeURIComponent(message[1]);
      const payload = JSON.parse(body.parts[0].text);
      messages.push({ id, payload, request: body });
      const references = payload.sources
        .map(({ reference }) => `[source ${reference}]`)
        .join(" ");
      return response.end(
        JSON.stringify({
          info: {
            role: "assistant",
            sessionID: id,
            providerID: "momentum",
            modelID: "draft",
            time: { completed: Date.now() },
            finish: "stop",
            tokens: { input: 8, output: 5 },
          },
          parts: [{ type: "text", text: `OpenCode fixture ${references}` }],
        }),
      );
    }
    const status = request.url === "/session/status";
    if (status) {
      const active = Object.fromEntries(
        [...sessions.entries()]
          .filter(([, value]) => !value.aborted)
          .map(([id]) => [id, { type: "busy" }]),
      );
      return response.end(JSON.stringify(active));
    }
    const abort = request.url?.match(/^\/session\/([^/]+)\/abort$/);
    if (abort) {
      sessions.get(decodeURIComponent(abort[1])).aborted = true;
      return response.end("true");
    }
    const retire = request.url?.match(/^\/session\/([^/]+)$/);
    if (retire && request.method === "DELETE") {
      sessions.delete(decodeURIComponent(retire[1]));
      return response.end("true");
    }
    response.statusCode = 404;
    return response.end(JSON.stringify({ message: "missing" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  return {
    server,
    messages,
    url: `http://127.0.0.1:${address.port}`,
  };
}

async function readProof(
  sql,
  fixture,
  run,
  harness,
  elapsedMs,
  events,
  observedInput,
  coverage,
) {
  const [artifact] = await sql`
    SELECT body,checksum FROM run_artifacts WHERE run_id=${run.runId}`;
  const storedEvents = await sql`
    SELECT sequence,type,payload FROM run_events WHERE run_id=${run.runId}
    ORDER BY sequence`;
  const [stored] = await sql`
    SELECT id,scope,native_session_id,status,review_state,cleanup_pending
    FROM agent_runs WHERE id=${run.runId}`;
  assert.equal(stored.status, "completed");
  assert.equal(stored.review_state, "pending");
  assert.equal(stored.cleanup_pending, false);
  assert.equal(
    (
      await sql`
    SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
    )[0].count,
    "1",
  );
  assert.ok(storedEvents.length >= 1);
  assert.ok(
    storedEvents.some(
      ({ type }) => type === "run_completed" || type === "simulation_completed",
    ),
  );
  assert.ok(artifact?.body);
  assert.equal(
    artifact.checksum,
    createHash("sha256").update(artifact.body).digest("hex"),
  );
  const provenance = deriveRunProvenance(artifact.body, stored.scope);
  const expectedSources = fixture.sourceSnapshots.map((item, index) => ({
    index: index + 1,
    id: item.id,
    version: item.version,
    title: item.title,
    body: item.body,
    checksum: createHash("sha256").update(item.body).digest("hex"),
  }));
  assert.deepEqual(provenance.sources, expectedSources);
  assert.deepEqual(provenance.unknownMarkers, []);
  assert.deepEqual(
    provenance.citations
      .map(({ sourceIndex }) => sourceIndex)
      .sort((a, b) => a - b),
    expectedSources.map(({ index }) => index),
  );
  assert.equal(
    new Set(provenance.citations.map(({ sourceIndex }) => sourceIndex)).size,
    expectedSources.length,
  );
  for (const citation of provenance.citations) {
    const expected = expectedSources[citation.sourceIndex - 1];
    assert.equal(citation.marker, `[source ${citation.sourceIndex}]`);
    assert.equal(citation.sourceId, expected.id);
    assert.equal(citation.sourceVersion, expected.version);
    assert.equal(citation.sourceChecksum, expected.checksum);
    assert.equal(citation.status, "authorized_reference");
    assert.equal(citation.claimVerified, false);
  }
  const report = createM18ComparableReport({
    fixture,
    momentumRunId: run.runId,
    nativeSessionId: stored.native_session_id,
    harness,
    outcome: "completed",
    elapsedMs,
    artifactBody: artifact.body,
    observedInput,
    outputShapeChecked: false,
    events: events.filter(({ type }) =>
      ["harness_started", "harness_step", "harness_finished"].includes(type),
    ),
    coverage: { kind: coverage },
  });
  const fullObservation = harness.id === "mock";
  if (fullObservation && observedInput) {
    const expected = fixture.scope;
    const observed = observedInput.scope;
    const mismatchLabels = [
      [
        "companion",
        JSON.stringify(expected.companion) !==
          JSON.stringify(observed.companion),
      ],
      ["goal", expected.goal !== observed.goal],
      ["questTitle", expected.questTitle !== observed.questTitle],
      ["questNotes", expected.questNotes !== observed.questNotes],
      [
        "items",
        JSON.stringify(
          expected.items.map(({ id, version, title, body }) => [
            id,
            version,
            title,
            body,
          ]),
        ) !==
          JSON.stringify(
            observed.items.map(({ id, version, title, body }) => [
              id,
              version,
              title,
              body,
            ]),
          ),
      ],
      [
        "capabilityIds",
        JSON.stringify(expected.capabilityIds) !==
          JSON.stringify(observed.capabilityIds),
      ],
    ]
      .filter(([, mismatch]) => mismatch)
      .map(([label]) => label);
    assert.equal(
      mismatchLabels.length,
      0,
      `M18 Mock dispatch scope mismatch: ${mismatchLabels.join(",") || "none"}`,
    );
  }
  assert.equal(report.checks.inputComparable, fullObservation);
  assert.equal(report.checks.sourceSnapshotsBound, fullObservation);
  assert.equal(report.checks.capabilitySetBound, fullObservation);
  assert.equal(report.artifact.present, true);
  if (harness.id === "mock") assert.equal(stored.native_session_id, null);
  else {
    assert.ok(stored.native_session_id);
    assert.notEqual(stored.native_session_id, stored.id);
    assert.ok(report.identifiers.nativeSessionIdSha256);
  }
  const reportText = JSON.stringify(report);
  for (const source of fixture.sourceSnapshots)
    assert.equal(reportText.includes(source.body), false);
  for (const forbidden of [
    "https://",
    "http://",
    "Authorization:",
    "Bearer ",
    "sk-",
    "C:\\",
    "/Users/",
  ])
    assert.equal(reportText.includes(forbidden), false);
  return {
    report,
    artifact: artifact.body,
    events: storedEvents,
    provenance,
    stored,
  };
}

test(
  "M18-02 compares durable Mock, OpenCode wire, and Codex relay controls across all roles",
  { timeout: 120_000 },
  async () => {
    const priorFixtureFlag = process.env.MOMENTUM_ALLOW_RELAY_FIXTURES;
    const priorNativeFlag = process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
    const priorCodexVersion = process.env.MOMENTUM_CODEX_CLI_VERSION;
    process.env.MOMENTUM_ALLOW_RELAY_FIXTURES = "0";
    process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
    process.env.MOMENTUM_CODEX_CLI_VERSION = CODEX_VERSION;
    const database = await createDisposableDatabase("momentum_m18_controls", {
      sqlOptions: { max: 8, onnotice: () => {} },
    });
    const wire = await fakeOpenCodeWire();
    const { sql, url } = database;
    const [{ id: agentId }] = await sql`
      SELECT id FROM agents WHERE template_id='scout'`;
    await sql`UPDATE agents SET enabled=true WHERE id=${agentId}`;
    await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled)
      VALUES(${agentId},'read_library',true),(${agentId},'write_draft',true)
      ON CONFLICT (agent_id,capability_id) DO UPDATE SET enabled=true`;
    await registerWorkstation(
      sql,
      CODEX_RUNNER_ID,
      "M18 fixture runner",
      WORKSTATION_RELAY_PROTOCOL,
      [
        {
          id: "codex",
          model: CODEX_MODEL,
          version: CODEX_VERSION,
          available: true,
          capabilities: ["read_library", "write_draft"],
        },
      ],
    );
    const mockCalls = [];
    const mockWorker = createWorker(
      url,
      new HarnessRegistry([new CapturingMockAdapter(mockCalls)]),
    );
    const openAdapter = new OpenCodeAdapter("momentum/draft", wire.url);
    const openWorker = createWorker(url, new HarnessRegistry([openAdapter]));
    const codexAdapter = new WorkstationAdapter(
      CODEX_HARNESS,
      sql,
      CODEX_RUNNER_ID,
      CODEX_MODEL,
      CODEX_VERSION,
    );
    const codexWorker = createWorker(url, new HarnessRegistry([codexAdapter]));
    const controls = [
      { id: "mock", worker: mockWorker, model: null, version: null },
      {
        id: "opencode",
        worker: openWorker,
        model: "momentum/draft",
        version: "1.19.3",
      },
      {
        id: "codex",
        worker: codexWorker,
        model: CODEX_MODEL,
        version: CODEX_VERSION,
      },
    ];
    const reports = new Map();
    try {
      for (const fixture of M18_FIXTURES) {
        const storedFixture = dbFixture(fixture);
        await seedSources(sql, storedFixture);
        for (const control of controls) {
          const samples = [];
          for (let repeat = 0; repeat < REPEATS; repeat += 1) {
            const run = await seedRun(
              sql,
              agentId,
              storedFixture,
              control.id,
              control.model,
              control.version,
            );
            const started = performance.now();
            let relayInput;
            if (control.id === "codex") {
              const active = control.worker.runOnce();
              relayInput = await waitForDispatch(sql);
              assert.deepEqual(
                relayInput.input.sources,
                storedFixture.sourceSnapshots.map(({ title, body }) => ({
                  title,
                  body,
                })),
              );
              assert.equal(relayInput.input.goal, storedFixture.scope.goal);
              assert.equal(
                relayInput.input.title,
                storedFixture.scope.questTitle,
              );
              assert.equal(
                relayInput.input.notes,
                storedFixture.scope.questNotes,
              );
              assert.deepEqual(
                relayInput.input.companion,
                storedFixture.scope.companion,
              );
              assert.equal("runId" in relayInput.input, false);
              assert.equal("capabilityIds" in relayInput.input, false);
              await beginWorkstationExecution(sql, CODEX_RUNNER_ID, relayInput);
              await appendWorkstationEvent(sql, CODEX_RUNNER_ID, {
                ...relayInput,
                sequence: 0,
                type: "started",
              });
              await appendWorkstationEvent(sql, CODEX_RUNNER_ID, {
                ...relayInput,
                sequence: 1,
                type: "step",
              });
              await appendWorkstationEvent(sql, CODEX_RUNNER_ID, {
                ...relayInput,
                sequence: 2,
                type: "finished",
              });
              const references = storedFixture.sourceSnapshots
                .map((_, index) => `[source ${index + 1}]`)
                .join(" ");
              await finishWorkstationRequest(sql, CODEX_RUNNER_ID, {
                ...relayInput,
                status: "completed",
                nativeSessionId: relayInput.requestId,
                artifactBody: `Codex fixture ${fixture.role} ${references}`,
              });
              const [terminal] = await sql`
                SELECT state,result FROM workstation_requests
                WHERE request_id=${relayInput.requestId}`;
              assert.equal(terminal.state, "completed");
              assert.equal(
                terminal.result.artifactBody,
                `Codex fixture ${fixture.role} ${references}`,
              );
              await active;
              const [acknowledged] = await sql`
                SELECT state,payload,result FROM workstation_requests
                WHERE request_id=${relayInput.requestId}`;
              assert.equal(acknowledged.state, "completed");
              assert.deepEqual(acknowledged.payload, {});
              assert.equal(acknowledged.result, null);
            } else {
              await control.worker.runOnce();
            }
            const elapsedMs = performance.now() - started;
            const finished = await waitFor(
              sql,
              run.runId,
              ({ status }) => status === "completed",
            );
            const events = await sql`
              SELECT type,payload FROM run_events WHERE run_id=${run.runId}
              ORDER BY sequence`;
            const harness =
              control.id === "mock"
                ? { id: "mock", name: "Local simulation", simulated: true }
                : control.id === "opencode"
                  ? {
                      id: "opencode",
                      name: "OpenCode",
                      simulated: false,
                      model: control.model,
                      version: control.version,
                    }
                  : {
                      id: "codex",
                      name: "Codex",
                      simulated: false,
                      model: control.model,
                      version: control.version,
                    };
            const proof = await readProof(
              sql,
              storedFixture,
              run,
              harness,
              elapsedMs,
              events,
              control.id === "mock" ? mockCalls.at(-1) : undefined,
              control.id === "mock"
                ? "adapter-boundary"
                : control.id === "opencode"
                  ? "opencode-wire"
                  : "codex-relay",
            );
            if (control.id === "mock")
              assert.equal(mockCalls.at(-1).runId, run.runId);
            if (control.id === "opencode") {
              const message = wire.messages.at(-1);
              assert.equal(message.payload.goal, storedFixture.scope.goal);
              assert.equal(
                message.payload.quest,
                storedFixture.scope.questTitle,
              );
              assert.equal(
                message.payload.selectedQuestNotes,
                storedFixture.scope.questNotes,
              );
              assert.deepEqual(
                message.payload.sources,
                storedFixture.scope.items.map(({ title, body }, index) => ({
                  reference: index + 1,
                  title,
                  body,
                })),
              );
              assert.ok(
                message.request.system.includes(
                  storedFixture.scope.companion.instructions,
                ),
              );
              assert.ok(
                message.request.system.includes(
                  `You are ${storedFixture.scope.companion.name}, the Momentum ${storedFixture.scope.companion.role}.`,
                ),
              );
              assert.ok(
                message.request.system.includes(
                  `Specialties: ${storedFixture.scope.companion.specialties.join(", ")}.`,
                ),
              );
              assert.deepEqual(message.request.tools, { "*": false });
              assert.equal("runId" in message.payload, false);
              assert.equal("capabilityIds" in message.payload, false);
            }
            samples.push({ ...proof, elapsedMs, finished });
          }
          reports.set(`${fixture.role}:${control.id}`, samples);
          assert.equal(samples.length, REPEATS);
          assert.ok(
            samples.every(
              ({ elapsedMs }) => Number.isFinite(elapsedMs) && elapsedMs >= 0,
            ),
          );
          assert.ok(
            samples.every(
              ({ report }) => report.usage.inputTokens === "unknown",
            ),
          );
        }
      }
      assert.equal(wire.messages.length, M18_FIXTURES.length * REPEATS);
      for (const message of wire.messages) {
        assert.equal("runId" in message.payload, false);
        assert.equal("capabilityIds" in message.payload, false);
      }
      assert.ok(
        [...reports.values()].every(
          ([first, second]) =>
            first.report.input.expectedScopeSha256 ===
              second.report.input.expectedScopeSha256 &&
            first.report.input.observedScopeSha256 ===
              second.report.input.observedScopeSha256,
        ),
      );
      for (const fixture of M18_FIXTURES) {
        const mock = reports.get(`${fixture.role}:mock`)[0];
        const open = reports.get(`${fixture.role}:opencode`)[0];
        const codex = reports.get(`${fixture.role}:codex`)[0];
        assert.equal(mock.stored.native_session_id, null);
        assert.ok(open.stored.native_session_id);
        assert.ok(codex.stored.native_session_id);
        assert.deepEqual(open.report.input.observedCapabilityIds, []);
        assert.deepEqual(codex.report.input.observedCapabilityIds, []);
        assert.equal(open.report.input.observedScopeSha256, null);
        assert.equal(codex.report.input.observedScopeSha256, null);
        assert.notEqual(open.stored.native_session_id, mock.stored.id);
        assert.notEqual(codex.stored.native_session_id, mock.stored.id);
        assert.notEqual(
          open.stored.native_session_id,
          codex.stored.native_session_id,
        );
        assert.equal(
          mock.report.input.expectedScopeSha256,
          open.report.input.expectedScopeSha256,
        );
        assert.equal(
          open.report.input.expectedScopeSha256,
          codex.report.input.expectedScopeSha256,
        );
        assert.equal(
          mock.report.input.expectedSourceSnapshotSha256,
          codex.report.input.expectedSourceSnapshotSha256,
        );
      }
    } finally {
      await Promise.all([
        mockWorker.sql.end({ timeout: 5 }),
        openWorker.sql.end({ timeout: 5 }),
        codexWorker.sql.end({ timeout: 5 }),
      ]);
      wire.server.close();
      await database.close();
      if (priorFixtureFlag === undefined)
        delete process.env.MOMENTUM_ALLOW_RELAY_FIXTURES;
      else process.env.MOMENTUM_ALLOW_RELAY_FIXTURES = priorFixtureFlag;
      if (priorNativeFlag === undefined)
        delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
      else process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = priorNativeFlag;
      if (priorCodexVersion === undefined)
        delete process.env.MOMENTUM_CODEX_CLI_VERSION;
      else process.env.MOMENTUM_CODEX_CLI_VERSION = priorCodexVersion;
    }
  },
);
