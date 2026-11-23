import assert from "node:assert/strict";
import { test } from "node:test";
import {
  M18_CANDIDATES,
  compareArtifactDigest,
  evaluateAllCandidates,
  evaluateCandidate,
} from "../scripts/m18-candidate-probe.mjs";

const OFFLINE_ENVIRONMENT = {
  docker: { available: false, serverVersion: null },
  python: { available: false, version: null },
  exactRuntimeImagesChecked: false,
  exactRuntimeImages: {
    hermes: { image: null, present: false, digest: null },
    octop: { image: null, present: false, digest: null },
  },
  paidModelsContacted: false,
  workspaceMounted: false,
  credentialsLoaded: false,
  socketsExposed: false,
};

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
    environmentEvidence: OFFLINE_ENVIRONMENT,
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
    assert.equal(report.artifactCheck.status, "unknown");
    assert.equal(report.artifactCheck.comparable, false);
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

test("artifact digest checks distinguish match, mismatch, and unknown", () => {
  const expectedHermes =
    "sha256:1a355ebc8981a4b72a28f4e47e347ba4f0f172b43dc876e5768d175a07c67b22";
  assert.equal(compareArtifactDigest("hermes", expectedHermes).status, "match");
  assert.equal(
    compareArtifactDigest("hermes", "sha256:" + "0".repeat(64)).status,
    "mismatch",
  );
  assert.equal(
    compareArtifactDigest("hermes", "nousresearch/hermes-agent:v0.23.1").status,
    "unknown",
  );
  assert.equal(
    compareArtifactDigest("hermes", "nousresearch/hermes-agent:v0.23.1")
      .comparable,
    false,
  );
  assert.equal(compareArtifactDigest("octop", null).status, "unknown");
  assert.equal(compareArtifactDigest("octop", null).comparable, false);
});

test("candidate probe rejects unknown roles and candidates", () => {
  assert.throws(() => evaluateCandidate("unknown"), /Unknown M18 candidate/);
  assert.throws(
    () => evaluateCandidate("hermes", { roles: ["unknown"] }),
    /Unknown M18 role/,
  );
});
