import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { buildDraftPrompt } from "../scripts/workstation-executor.mjs";
import { MOCK_HARNESS } from "../worker-dist/lib/harness.js";
import { MockAdapter } from "../worker-dist/worker/adapters/mock.js";
import {
  M18_CANCELLATION_CHECKPOINT_MS,
  M18_COMPANION,
  M18_FIXTURE_REVISION,
  M18_FIXTURES,
  M18_REALISTIC_TIMEOUT_MS,
  M18_TEST_WATCHDOG_MS,
  createM18ComparableReport,
  m18ExecutionInput,
} from "../worker-dist/worker/evaluation-fixtures.js";

test("M18 fixtures are meaningful, bounded, and role-complete", () => {
  assert.equal(M18_FIXTURE_REVISION, "M18-01-fixture-v1");
  assert.deepEqual(
    M18_FIXTURES.map(({ role }) => role),
    ["research", "drafting", "planning"],
  );
  for (const fixture of M18_FIXTURES) {
    assert.equal(fixture.scope.companion, M18_COMPANION);
    assert.deepEqual(fixture.scope.capabilityIds, [
      "read_library",
      "write_draft",
    ]);
    assert.ok(fixture.scope.goal.startsWith(fixture.goal));
    assert.ok(fixture.scope.goal.includes(fixture.outputSchema.description));
    for (const field of fixture.outputSchema.requiredFields)
      assert.ok(fixture.scope.goal.includes(field));
    assert.ok(fixture.sourceSnapshots.length >= 2);
    assert.deepEqual(
      fixture.scope.items.map(({ id, version, title, body }) => ({
        id,
        version,
        title,
        body,
      })),
      fixture.sourceSnapshots,
    );
    assert.ok(fixture.outputSchema.requiredFields.length >= 3);
    assert.equal(fixture.outputSchema.mediaType, "application/json");
  }
});

test("the real MockAdapter boundary produces comparable redacted reports", async () => {
  const adapter = new MockAdapter();
  const reports = [];
  for (const fixture of M18_FIXTURES) {
    const events = [];
    const input = m18ExecutionInput(fixture, `momentum-${fixture.role}`);
    const started = Date.now();
    const result = await adapter.execute({ nativeId: null }, input, {
      signal: new AbortController().signal,
      authorize: async () => {},
      emit: async (event) => events.push(event),
    });
    reports.push(
      createM18ComparableReport({
        fixture,
        momentumRunId: input.runId,
        nativeSessionId: null,
        harness: MOCK_HARNESS,
        outcome: "completed",
        elapsedMs: Date.now() - started,
        artifactBody: result.body,
        events,
        observedInput: input,
        outputShapeChecked: false,
        coverage: { kind: "adapter-boundary" },
      }),
    );
  }

  assert.equal(reports.length, 3);
  for (const report of reports) {
    assert.equal(report.fixtureRevision, M18_FIXTURE_REVISION);
    assert.equal(report.identifiers.nativeSessionIdSha256, null);
    assert.equal(report.harness.id, "mock");
    assert.equal(report.input.realisticTimeoutMs, M18_REALISTIC_TIMEOUT_MS);
    assert.equal(report.input.testWatchdogMs, M18_TEST_WATCHDOG_MS);
    assert.equal(
      report.input.cancellationCheckpointMs,
      M18_CANCELLATION_CHECKPOINT_MS,
    );
    assert.equal(report.usage.inputTokens, "unknown");
    assert.equal(report.usage.outputTokens, "unknown");
    assert.equal(report.artifact.present, true);
    assert.equal(report.checks.inputComparable, true);
    assert.equal(report.checks.sourceSnapshotsBound, true);
    assert.equal(report.checks.capabilitySetBound, true);
    assert.equal(report.checks.rawBodiesOmitted, true);
    assert.equal(report.checks.urlsOmitted, true);
    assert.equal(report.checks.promptsOmitted, true);
  }

  const fixture = M18_FIXTURES[0];
  const input = m18ExecutionInput(fixture, "mutation-run");
  for (const mutate of [
    (scope) => ({ ...scope, goal: `${scope.goal} mutated` }),
    (scope) => ({
      ...scope,
      items: scope.items.map((item, index) =>
        index === 0 ? { ...item, body: `${item.body} mutated` } : item,
      ),
    }),
    (scope) => ({ ...scope, capabilityIds: ["write_draft"] }),
    (scope) => ({
      ...scope,
      capabilityIds: [
        "read_library",
        "write_draft",
        "private_secret_capability",
      ],
    }),
  ]) {
    const report = createM18ComparableReport({
      fixture,
      momentumRunId: input.runId,
      nativeSessionId: null,
      harness: MOCK_HARNESS,
      outcome: "completed",
      observedInput: { ...input, scope: mutate(input.scope) },
      coverage: { kind: "adapter-boundary" },
    });
    assert.equal(report.checks.inputComparable, false);
  }

  const first = reports[0];
  const alternate = createM18ComparableReport({
    fixture: M18_FIXTURES[0],
    momentumRunId: "another-momentum-run",
    nativeSessionId: "opaque-native-session",
    harness: { ...MOCK_HARNESS, model: "fixture-model", version: "fixture-1" },
    outcome: "completed",
    artifactBody: "different redacted artifact",
    observedInput: m18ExecutionInput(M18_FIXTURES[0], "another-momentum-run"),
    outputShapeChecked: false,
    coverage: { kind: "scope-only" },
  });
  assert.deepEqual(alternate.input, first.input);
  assert.notEqual(
    alternate.identifiers.momentumRunIdSha256,
    alternate.identifiers.nativeSessionIdSha256,
  );
  assert.equal(alternate.checks.inputComparable, true);
  assert.ok(
    !JSON.stringify(first).includes(M18_FIXTURES[0].sourceSnapshots[0].body),
  );
  assert.ok(!JSON.stringify(first).includes(M18_COMPANION.instructions));
});

test("metadata sentinels cannot leak bodies, URLs, secrets, or paths", () => {
  const fixture = M18_FIXTURES[0];
  const sentinels = [
    "https://private.example.invalid/fixture-secret",
    "sk-live-fixture-secret",
    "C:\\private\\fixture\\source.txt",
    "fixture body must stay out of reports",
  ];
  const report = createM18ComparableReport({
    fixture,
    momentumRunId: "run-with-private-sentinel",
    nativeSessionId: "native-with-private-sentinel",
    harness: {
      ...MOCK_HARNESS,
      model: sentinels[0],
      version: sentinels[2],
    },
    outcome: "failed",
    artifactBody: sentinels.join(" "),
    coverage: { kind: "scope-only" },
  });
  const serialized = JSON.stringify(report);
  for (const sentinel of sentinels) assert.ok(!serialized.includes(sentinel));
  assert.equal(report.harness.model, null);
  assert.equal(report.harness.version, null);
  assert.match(report.identifiers.momentumRunIdSha256, /^[a-f0-9]{64}$/);
  assert.match(report.identifiers.nativeSessionIdSha256, /^[a-f0-9]{64}$/);
});

test("the fast watchdog records an explicit cancellation checkpoint", async () => {
  const fixture = M18_FIXTURES[2];
  const controller = new AbortController();
  const started = Date.now();
  const pending = new Promise((resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(new Error("cancelled")),
      {
        once: true,
      },
    );
    setTimeout(resolve, M18_TEST_WATCHDOG_MS * 2);
  });
  setTimeout(() => controller.abort(), M18_CANCELLATION_CHECKPOINT_MS);
  await assert.rejects(pending, /cancelled/);
  const report = createM18ComparableReport({
    fixture,
    momentumRunId: "momentum-cancelled",
    nativeSessionId: "opaque-native-session",
    harness: { ...MOCK_HARNESS, model: null, version: null },
    outcome: "cancelled",
    elapsedMs: Date.now() - started,
    cancellation: { requested: true, observed: true, acknowledged: false },
    coverage: { kind: "scope-only" },
  });
  assert.equal(report.outcome, "cancelled");
  assert.deepEqual(report.cancellation, {
    requested: true,
    observed: true,
    acknowledged: false,
    cleanup: "unknown",
  });
  assert.match(report.identifiers.nativeSessionIdSha256, /^[a-f0-9]{64}$/);
  await delay(0);
});

test("Codex payload parity reaches the existing prompt boundary for every role", () => {
  const instructions = new Set();
  for (const fixture of M18_FIXTURES) {
    const input = m18ExecutionInput(fixture, `codex-${fixture.role}`);
    const prompt = buildDraftPrompt({
      companion: input.companion,
      title: input.scope.questTitle,
      goal: input.scope.goal,
      notes: input.scope.questNotes,
      sources: input.scope.items.map(({ title, body }) => ({ title, body })),
      revisionFeedback: input.scope.revisionNote,
    });
    const [instruction, payloadText] = prompt.split("\n\n", 2);
    const payload = JSON.parse(payloadText);
    instructions.add(instruction);
    assert.equal(payload.companion.instructions, M18_COMPANION.instructions);
    assert.equal(payload.goal, fixture.scope.goal);
    assert.deepEqual(
      payload.sources,
      fixture.sourceSnapshots.map(({ title, body }, index) => ({
        reference: index + 1,
        title,
        body,
      })),
    );
    const parity = createM18ComparableReport({
      fixture,
      momentumRunId: input.runId,
      nativeSessionId: `native-${fixture.role}`,
      harness: {
        id: "codex",
        name: "Codex",
        simulated: false,
        model: "gpt-6-luna",
        version: "fixture-codex",
      },
      outcome: "completed",
      outputShapeChecked: false,
      coverage: { kind: "codex-payload-parity" },
    });
    assert.equal(parity.coverage.kind, "codex-payload-parity");
    assert.equal(parity.checks.inputComparable, false);
  }
  assert.equal(instructions.size, 1);
});

test("invalid measurements and unknown events fail closed without raw labels", () => {
  const fixture = M18_FIXTURES[0];
  const input = m18ExecutionInput(fixture, "measurement-run");
  const report = createM18ComparableReport({
    fixture,
    momentumRunId: input.runId,
    nativeSessionId: null,
    harness: MOCK_HARNESS,
    outcome: "blocked",
    observedInput: input,
    elapsedMs: Number.NaN,
    usage: { inputTokens: -1, outputTokens: Number.POSITIVE_INFINITY },
    events: [{ type: "harness_finished" }, { type: "secret-event-name" }],
    cancellation: {
      requested: true,
      observed: true,
      acknowledged: false,
      cleanupPending: true,
    },
    coverage: { kind: "adapter-boundary" },
  });
  assert.equal(report.elapsedMs, "unknown");
  assert.deepEqual(report.usage, {
    inputTokens: "unknown",
    outputTokens: "unknown",
  });
  assert.deepEqual(report.events, {
    types: ["harness_finished"],
    count: 1,
    unknownCount: 1,
    validationPassed: false,
  });
  assert.equal(report.cancellation.cleanup, "pending");
  assert.ok(!JSON.stringify(report).includes("secret-event-name"));
});

test("scope serialization preserves the same inputs while keeping IDs distinct", () => {
  const fixture = M18_FIXTURES[0];
  const first = m18ExecutionInput(fixture, "momentum-run-a");
  const second = m18ExecutionInput(fixture, "momentum-run-b");
  assert.notEqual(first.runId, second.runId);
  assert.deepEqual(
    { ...first, runId: undefined },
    { ...second, runId: undefined },
  );
  const parsed = JSON.parse(JSON.stringify(first));
  assert.deepEqual(parsed.scope.items, fixture.scope.items);
  assert.deepEqual(parsed.scope.capabilityIds, ["read_library", "write_draft"]);
});
