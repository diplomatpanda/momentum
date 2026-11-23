import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  M18_FIXTURE_REVISION,
  M18_FIXTURES,
} from "../worker-dist/worker/evaluation-fixtures.js";

/**
 * M18-03 is deliberately a probe, not a Momentum adapter. These records pin
 * the reviewed source revisions while keeping installation and credentials
 * outside the repository and outside the default test path.
 */
export const M18_CANDIDATES = Object.freeze({
  hermes: Object.freeze({
    id: "hermes",
    name: "Hermes Agent",
    version: "0.23.1",
    source: "https://github.com/NousResearch/hermes-agent.git",
    revision: "3b421578588243f920886e6fe79a6faa87ea026e",
    revisionShort: "3b42157",
    artifact: Object.freeze({
      kind: "docker-manifest",
      ref: "nousresearch/hermes-agent@sha256:1a355ebc8981a4b72a28f4e47e347ba4f0f172b43dc876e5768d175a07c67b22",
      platform: "linux/amd64",
    }),
    protocol: Object.freeze({
      transport: "http",
      health: "/v1/health",
      createRun: "POST /v1/runs",
      readRun: "GET /v1/runs/:id",
      events: "GET /v1/runs/:id/events",
      cancel: "POST /v1/runs/:id/cancel",
    }),
  }),
  octop: Object.freeze({
    id: "octop",
    name: "Octop",
    version: "1.0.3b5",
    source: "https://github.com/TencentCloud/Octop.git",
    revision: "cd17e8d3551a22e6757f11e030879420243c089f",
    revisionShort: "cd17e8d",
    artifact: Object.freeze({
      kind: "python-wheel",
      ref: "https://github.com/TencentCloud/Octop/releases/download/v1.0.3b5/octop-1.0.3b5-py3-none-any.whl",
      sha256:
        "e9c27d11508f1f091d84c2edc425cf6dbe943f28eb584c85af74ad24e6203b8e",
      requiresPython: ">=3.12",
      startup: "octop run",
      health: "GET /api/health",
      dependencyPins: "lower-bounds-only",
      greenfieldDatabase: "sqlite-deferred-until-setup",
    }),
    protocol: Object.freeze({
      transport: "http+websocket",
      health: "GET /api/health",
      auth: "POST /api/auth/login",
      createRun: "POST /api/agents/:id/threads",
      readRun: "GET /api/agents/:id/threads/:thread_id/history",
      events: "GET /api/agents/:id/threads/:thread_id/trajectory/stream",
      chat: "WebSocket /api/agents/:id/chat/ws?token=<jwt>",
      cancel: 'WebSocket frame {"type":"cancel","thread_id":"..."}',
    }),
  }),
});

const PRIVATE_SENTINEL = "private-fixture-input-must-not-leak";
const ROLE_IDS = new Set(["research", "drafting", "planning"]);
const EXPECTED_ARTIFACT_DIGESTS = Object.freeze({
  hermes:
    "sha256:1a355ebc8981a4b72a28f4e47e347ba4f0f172b43dc876e5768d175a07c67b22",
  octop:
    "sha256:e9c27d11508f1f091d84c2edc425cf6dbe943f28eb584c85af74ad24e6203b8e",
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function selectedInput(fixture, runId) {
  return {
    runId,
    role: fixture.role,
    goal: fixture.goal,
    outputSchema: fixture.outputSchema,
    companion: fixture.scope.companion,
    sources: fixture.sourceSnapshots.map(({ id, version, title, body }) => ({
      id,
      version,
      title,
      body,
    })),
    capabilityIds: [...fixture.scope.capabilityIds],
    privateNote: PRIVATE_SENTINEL,
  };
}

/**
 * A deterministic local-model and protocol double. It models only supported
 * lifecycle operations needed for qualification; it never binds a socket,
 * launches a candidate, reads the workspace, or accepts credentials.
 */
export class OfflineLifecycleFixture {
  constructor(candidate) {
    this.candidate = candidate;
    this.sessions = new Map();
    this.events = [];
    this.restarted = false;
  }

  health() {
    return {
      ok: true,
      candidate: this.candidate.id,
      version: this.candidate.version,
      protocol: this.candidate.protocol.transport,
      tools: "deny-all",
      network: "loopback-only",
      filesystem: "private-sandbox-only",
    };
  }

  createRun(input) {
    if (this.sessions.has(input.runId)) {
      const existing = this.sessions.get(input.runId);
      return { ...existing, duplicate: true };
    }
    const nativeId = `${this.candidate.id}-session-${this.sessions.size + 1}`;
    const session = {
      runId: input.runId,
      nativeId,
      state: "queued",
      input: clone(input),
      output: null,
      cleanup: false,
      generation: 1,
    };
    this.sessions.set(input.runId, session);
    this.events.push({ runId: input.runId, type: "created", nativeId });
    return clone(session);
  }

  execute(runId) {
    const session = this.sessions.get(runId);
    if (!session) throw new Error("unknown run");
    if (session.state === "completed" || session.state === "cancelled")
      return clone(session);
    session.state = "running";
    this.events.push({ runId, type: "started", nativeId: session.nativeId });
    const references = session.input.sources
      .map((_, index) => `[source ${index + 1}]`)
      .join(" ");
    session.output = `deterministic local model (${session.input.role}) ${references}`;
    session.state = "completed";
    this.events.push({ runId, type: "completed", nativeId: session.nativeId });
    return clone(session);
  }

  cancel(runId) {
    const session = this.sessions.get(runId);
    if (!session) throw new Error("unknown run");
    if (session.state === "completed")
      return { ...clone(session), acknowledged: false };
    session.state = "cancelled";
    session.output = null;
    session.cleanup = true;
    this.events.push({ runId, type: "cancelled", nativeId: session.nativeId });
    return { ...clone(session), acknowledged: true };
  }

  read(runId) {
    const session = this.sessions.get(runId);
    return session ? clone(session) : null;
  }

  restart() {
    this.restarted = true;
    for (const session of this.sessions.values()) {
      if (session.state === "running" || session.state === "queued") {
        session.generation += 1;
        session.state = "queued";
      }
    }
  }

  cleanup(runId) {
    const session = this.sessions.get(runId);
    if (!session) return false;
    session.cleanup = true;
    return true;
  }
}

function check(name, passed, details = undefined) {
  return { name, passed: Boolean(passed), ...(details ? { details } : {}) };
}

function normalizeDigest(value) {
  if (typeof value !== "string") return null;
  const digest = value.includes("@")
    ? value.slice(value.lastIndexOf("@") + 1)
    : value;
  return /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : null;
}

/** Compare an observed immutable digest without treating a mutable tag as proof. */
export function compareArtifactDigest(candidateId, observedDigest) {
  const expectedDigest = EXPECTED_ARTIFACT_DIGESTS[candidateId];
  if (!expectedDigest) throw new Error(`Unknown M18 candidate: ${candidateId}`);
  const observed = normalizeDigest(observedDigest);
  return {
    expectedDigest,
    observedDigest: observed,
    comparable: observed !== null,
    status:
      observed === null
        ? "unknown"
        : observed === expectedDigest
          ? "match"
          : "mismatch",
  };
}

function runChecks(candidate, fixture) {
  const protocol = new OfflineLifecycleFixture(candidate);
  const runId = `m18-03-${candidate.id}-${fixture.role}-${randomUUID()}`;
  const input = selectedInput(fixture, runId);
  const checks = [];
  const started = performance.now();
  const health = protocol.health();
  checks.push(
    check("pinned-source", /^[0-9a-f]{40}$/.test(candidate.revision)),
  );
  checks.push(
    check(
      "supported-protocol",
      health.ok && health.version === candidate.version,
    ),
  );
  checks.push(check("deny-all-tools", health.tools === "deny-all"));
  checks.push(check("loopback-network", health.network === "loopback-only"));
  checks.push(
    check(
      "private-sandbox-filesystem",
      health.filesystem === "private-sandbox-only",
    ),
  );

  const first = protocol.createRun(input);
  const duplicate = protocol.createRun(input);
  checks.push(
    check(
      "duplicate-create-is-idempotent",
      duplicate.duplicate && duplicate.nativeId === first.nativeId,
    ),
  );
  checks.push(check("native-session-separate", first.nativeId !== runId));
  checks.push(
    check(
      "selected-sources-only",
      first.input.sources.length === fixture.sourceSnapshots.length &&
        first.input.sources.every(({ id, title, body }) =>
          fixture.sourceSnapshots.some(
            (source) =>
              source.id === id &&
              source.title === title &&
              source.body === body,
          ),
        ),
    ),
  );
  // The private sentinel is intentionally retained only inside the fixture
  // request so the test can prove it is not present in the generated output.
  const completed = protocol.execute(runId);
  checks.push(
    check(
      "event-stream-observable",
      protocol.events.some((event) => event.type === "started") &&
        protocol.events.some((event) => event.type === "completed"),
    ),
  );
  checks.push(
    check(
      "single-artifact",
      completed.state === "completed" && typeof completed.output === "string",
    ),
  );
  checks.push(
    check(
      "private-input-not-in-output",
      !completed.output.includes(PRIVATE_SENTINEL),
    ),
  );
  const completedAgain = protocol.execute(runId);
  checks.push(
    check(
      "duplicate-execute-is-idempotent",
      completedAgain.output === completed.output &&
        protocol.events.filter(
          (event) => event.runId === runId && event.type === "completed",
        ).length === 1,
    ),
  );
  const beforeRestart = protocol.read(runId);
  protocol.restart();
  const afterRestart = protocol.read(runId);
  checks.push(
    check(
      "restart-reconciliation",
      protocol.restarted &&
        afterRestart.state === beforeRestart.state &&
        afterRestart.output === beforeRestart.output,
    ),
  );
  const restartRun = `${runId}-restart`;
  protocol.createRun({ ...input, runId: restartRun });
  protocol.restart();
  const recovered = protocol.execute(restartRun);
  checks.push(
    check(
      "restart-recovers-queued-run",
      recovered.state === "completed" && recovered.generation === 2,
    ),
  );
  const cancelledRun = `${runId}-cancel`;
  protocol.createRun({ ...input, runId: cancelledRun });
  const cancellation = protocol.cancel(cancelledRun);
  checks.push(
    check(
      "cancellation-acknowledged",
      cancellation.acknowledged && cancellation.state === "cancelled",
    ),
  );
  checks.push(check("cancel-cleanup", cancellation.cleanup === true));
  const secondRun = `${runId}-second`;
  const secondInput = { ...input, runId: secondRun, privateNote: undefined };
  const second = protocol.execute(protocol.createRun(secondInput).runId);
  checks.push(
    check(
      "private-input-not-persisted-to-next-run",
      !JSON.stringify(second).includes(PRIVATE_SENTINEL),
    ),
  );
  const reconciled = protocol.read(runId);
  checks.push(
    check(
      "reconciliation-stable",
      JSON.stringify(reconciled) === JSON.stringify(protocol.read(runId)),
    ),
  );
  const cleaned = protocol.cleanup(runId);
  checks.push(
    check(
      "cleanup-confirmed",
      cleaned === true && protocol.read(runId).cleanup === true,
    ),
  );

  const passed = checks.filter(({ passed: value }) => value).length;
  return {
    role: fixture.role,
    runIdSha256: sha256(runId),
    nativeSessionIdSha256: sha256(first.nativeId),
    elapsedMs: Math.round(performance.now() - started),
    checks,
    passed,
    total: checks.length,
    artifact: completed.output,
    usage: "unknown",
  };
}

let environmentEvidenceCache;

function environmentEvidence() {
  if (environmentEvidenceCache) return environmentEvidenceCache;
  let docker = { available: false, serverVersion: null };
  try {
    const serverVersion = execFileSync(
      "docker",
      ["version", "--format", "{{.Server.Version}}"],
      {
        encoding: "utf8",
        timeout: 5_000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    docker = {
      available: Boolean(serverVersion),
      serverVersion: serverVersion || null,
    };
  } catch {
    // Evidence is intentionally truthful when Docker is absent or unreachable.
  }
  let python = { available: false, version: null };
  try {
    const version = execFileSync("python", ["--version"], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
    })
      .trim()
      .replace(/^Python\s+/i, "");
    python = { available: Boolean(version), version: version || null };
  } catch {
    // Keep the capability gap explicit when Python is absent.
  }
  const exactRuntimeImages = {};
  for (const [id, image] of Object.entries({
    hermes:
      "nousresearch/hermes-agent@sha256:1a355ebc8981a4b72a28f4e47e347ba4f0f172b43dc876e5768d175a07c67b22",
    octop: null,
  })) {
    if (!image) {
      exactRuntimeImages[id] = { image: null, present: false, digest: null };
      continue;
    }
    try {
      const digest = execFileSync(
        "docker",
        ["image", "inspect", image, "--format", "{{index .RepoDigests 0}}"],
        {
          encoding: "utf8",
          timeout: 5_000,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      exactRuntimeImages[id] = {
        image,
        present: Boolean(digest),
        digest: digest || null,
      };
    } catch {
      exactRuntimeImages[id] = { image, present: false, digest: null };
    }
  }
  environmentEvidenceCache = {
    docker,
    python,
    exactRuntimeImagesChecked: true,
    exactRuntimeImages,
    paidModelsContacted: false,
    workspaceMounted: false,
    credentialsLoaded: false,
    socketsExposed: false,
  };
  return environmentEvidenceCache;
}

export function evaluateCandidate(candidateId, options = {}) {
  const candidate = M18_CANDIDATES[candidateId];
  if (!candidate) throw new Error(`Unknown M18 candidate: ${candidateId}`);
  const fixtureIds = options.roles ?? ["research", "drafting", "planning"];
  const fixtures = fixtureIds.map((role) => {
    if (!ROLE_IDS.has(role)) throw new Error(`Unknown M18 role: ${role}`);
    return M18_FIXTURES.find((fixture) => fixture.role === role);
  });
  const evidence = options.environmentEvidence ?? environmentEvidence();
  const runs = fixtures.map((fixture) => runChecks(candidate, fixture));
  const checks = runs.flatMap((run) => run.checks);
  const passed = checks.filter(({ passed: value }) => value).length;
  const observedArtifact =
    candidate.id === "hermes"
      ? evidence.exactRuntimeImages.hermes.digest
      : null;
  const artifactCheck = compareArtifactDigest(candidate.id, observedArtifact);
  return {
    schemaVersion: 1,
    probe: "m18-03-candidate-offline-v1",
    fixtureRevision: M18_FIXTURE_REVISION,
    candidate: {
      id: candidate.id,
      name: candidate.name,
      version: candidate.version,
      source: candidate.source,
      revision: candidate.revision,
      artifact: candidate.artifact,
      protocol: candidate.protocol,
    },
    mode: "deterministic-local-model-fixture",
    evidenceKind: "fixture-only",
    evidence,
    artifactCheck,
    runtime: {
      status: "not_launched",
      artifactPresent: artifactCheck.status === "match",
      artifactDigest: artifactCheck.observedDigest,
    },
    checks: {
      passed,
      total: checks.length,
      fraction: `${passed}/${checks.length}`,
    },
    roles: runs.map(({ role, passed: rolePassed, total }) => ({
      role,
      passed: rolePassed,
      total,
      decision: "defer",
    })),
    runs,
    decision: "defer",
    blockedReasons: [
      "Exact candidate runtime was not launched; this report is protocol-fixture evidence only.",
      "No production adapter or candidate credentials are enabled by this probe.",
    ],
  };
}

export function evaluateAllCandidates(options = {}) {
  return Object.keys(M18_CANDIDATES).map((candidateId) =>
    evaluateCandidate(candidateId, options),
  );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const candidates = process.argv
    .slice(2)
    .filter((value) => !value.startsWith("--"));
  const reports = candidates.length
    ? candidates.map((candidate) => evaluateCandidate(candidate))
    : evaluateAllCandidates();
  process.stdout.write(`${JSON.stringify({ reports }, null, 2)}\n`);
}
