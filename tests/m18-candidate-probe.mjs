import assert from "node:assert/strict";
import { test } from "node:test";
import {
  M18_CANDIDATES,
  evaluateAllCandidates,
  evaluateCandidate,
} from "../scripts/m18-candidate-probe.mjs";

test("M18 candidates are pinned to official source revisions", () => {
  assert.equal(M18_CANDIDATES.hermes.version, "0.23.1");
  assert.equal(M18_CANDIDATES.hermes.revisionShort, "3b42157");
  assert.equal(
    M18_CANDIDATES.hermes.revision,
    "3b421578588243f920886e6fe79a6faa87ea026e",
  );
  assert.equal(M18_CANDIDATES.octop.version, "1.0.3b5");
  assert.equal(M18_CANDIDATES.octop.revisionShort, "cd17e8d");
  assert.equal(
    M18_CANDIDATES.octop.revision,
    "cd17e8d3551a22e6757f11e030879420243c089f",
  );
  assert.equal(M18_CANDIDATES.octop.artifact.startup, "octop run");
  assert.equal(
    M18_CANDIDATES.octop.artifact.dependencyPins,
    "lower-bounds-only",
  );
  for (const candidate of Object.values(M18_CANDIDATES)) {
    assert.match(candidate.source, /^https:\/\/github\.com\/.+\.git$/);
    assert.match(candidate.revision, /^[0-9a-f]{40}$/);
  }
});

test("offline candidate probes exercise lifecycle controls without provider access", () => {
  const reports = evaluateAllCandidates({
    roles: ["research", "drafting", "planning"],
  });
  assert.deepEqual(
    reports.map(({ candidate }) => candidate.id),
    ["hermes", "octop"],
  );
  for (const report of reports) {
    assert.equal(report.fixtureRevision, "M18-01-fixture-v1");
    assert.equal(report.mode, "deterministic-local-model-fixture");
    assert.equal(report.evidenceKind, "fixture-only");
    assert.equal(report.runtime.status, "not_launched");
    assert.equal(report.runtime.artifactPresent, false);
    assert.equal(report.decision, "defer");
    assert.equal(report.evidence.paidModelsContacted, false);
    assert.equal(report.evidence.workspaceMounted, false);
    assert.equal(report.evidence.credentialsLoaded, false);
    assert.equal(report.evidence.socketsExposed, false);
    assert.equal(report.runs.length, 3);
    assert.equal(report.checks.passed, report.checks.total);
    assert.ok(report.runs.every((run) => run.usage === "unknown"));
    assert.ok(report.runs.every((run) => run.artifact.includes("[source 1]")));
    assert.ok(
      report.runs.every(
        (run) => !run.artifact.includes("private-fixture-input"),
      ),
    );
    assert.ok(report.blockedReasons.length >= 1);
    assert.ok(
      report.candidate.artifact.ref.includes("@sha256:") ||
        report.candidate.artifact.ref.startsWith("https://"),
    );
  }
});

test("candidate probe rejects unknown roles and candidates", () => {
  assert.throws(() => evaluateCandidate("unknown"), /Unknown M18 candidate/);
  assert.throws(
    () => evaluateCandidate("hermes", { roles: ["unknown"] }),
    /Unknown M18 role/,
  );
});
