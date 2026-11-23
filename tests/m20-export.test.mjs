import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  link,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  canonicalJson,
  COMPLETION_TRAIL_MAX_BYTES,
  exportSyntheticCompletionTrailFixture,
  exportSyntheticFixture,
  validateBundle,
} from "../scripts/m20-export.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function tempDirectory() {
  return mkdtemp(join(tmpdir(), "momentum-m20-"));
}

async function rewriteManifest(bundle, recordsBytes, manifestPatch = () => {}) {
  const path = join(bundle, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.recordsSha256 = digest(recordsBytes);
  manifestPatch(manifest);
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function mutateRecords(bundle, mutate) {
  const path = join(bundle, "records.jsonl");
  const original = await readFile(path);
  const mutated = mutate(original);
  await writeFile(path, mutated);
  await rewriteManifest(bundle, mutated);
}

async function mutateRecord(bundle, predicate, mutate) {
  const path = join(bundle, "records.jsonl");
  const rows = (await readFile(path, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  const row = rows.find(predicate);
  assert.ok(row, "fixture record exists");
  mutate(row.record);
  row.recordSha256 = digest(
    Buffer.from(
      canonicalJson({ type: row.type, id: row.id, record: row.record }),
    ),
  );
  const bytes = Buffer.from(
    rows.map((entry) => canonicalJson(entry)).join("\n") + "\n",
    "utf8",
  );
  await writeFile(path, bytes);
  await rewriteManifest(bundle, bytes);
}

async function rewriteRows(bundle, transform, manifestPatch = () => {}) {
  const path = join(bundle, "records.jsonl");
  const rows = (await readFile(path, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  const nextRows = transform(rows);
  for (const row of nextRows)
    row.recordSha256 = digest(
      Buffer.from(
        canonicalJson({ type: row.type, id: row.id, record: row.record }),
      ),
    );
  const bytes = Buffer.from(
    nextRows.map((entry) => canonicalJson(entry)).join("\n") + "\n",
    "utf8",
  );
  await writeFile(path, bytes);
  await rewriteManifest(bundle, bytes, manifestPatch);
}

test("synthetic M20 export is deterministic, lossless, and database-free", async () => {
  const root = await tempDirectory();
  const first = join(root, "first");
  const second = join(root, "second");
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const firstResult = await exportSyntheticFixture(first, {
      generatedAt: "2026-01-04T03:04:05.123456Z",
    });
    await exportSyntheticFixture(second, {
      generatedAt: "2026-01-05T03:04:05.123456Z",
    });
    assert.deepEqual(firstResult.counts, {
      project: 1,
      content_item: 1,
      milestone: 1,
      quest: 2,
      quest_prerequisite: 1,
      source_link: 2,
      project_event: 2,
      companion: 1,
      attempt: 2,
      run_event: 2,
      artifact: 2,
      attachment: 1,
    });
    assert.equal(
      await readFile(join(first, "records.jsonl"), "utf8"),
      await readFile(join(second, "records.jsonl"), "utf8"),
    );
    const firstManifest = JSON.parse(
      await readFile(join(first, "manifest.json"), "utf8"),
    );
    const secondManifest = JSON.parse(
      await readFile(join(second, "manifest.json"), "utf8"),
    );
    delete firstManifest.generatedAt;
    delete secondManifest.generatedAt;
    assert.deepEqual(firstManifest, secondManifest);

    const lines = (await readFile(join(first, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const accepted = lines.find(
      (line) =>
        line.type === "attempt" && line.record.reviewState === "accepted",
    );
    const revision = lines.find(
      (line) =>
        line.type === "attempt" &&
        line.record.reviewState === "changes_requested",
    );
    const attachment = lines.find((line) => line.type === "attachment");
    assert.equal(accepted.record.previousRunId, revision.id);
    assert.equal(accepted.record.scope.unresolvedSources.length, 1);
    assert.equal(accepted.record.reviewDecisions[0].type, "accepted");
    assert.equal(
      attachment.record.sourceRefs.length,
      2,
      "one asset may be referenced repeatedly",
    );
  } finally {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    await rm(root, { recursive: true, force: true });
  }
});

test("completion trail fixture preserves legacy events, historical fields, and decision ordering", async () => {
  const root = await tempDirectory();
  try {
    const first = join(root, "first");
    const second = join(root, "second");
    await exportSyntheticCompletionTrailFixture(first, {
      generatedAt: "2026-01-10T00:00:00.000000Z",
    });
    await exportSyntheticCompletionTrailFixture(second, {
      generatedAt: "2026-01-11T00:00:00.000000Z",
    });
    const firstRecords = await readFile(join(first, "records.jsonl"), "utf8");
    const secondRecords = await readFile(join(second, "records.jsonl"), "utf8");
    assert.equal(firstRecords, secondRecords);
    const rows = firstRecords
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const legacy = rows.find(
      (row) =>
        row.type === "project_event" &&
        row.record.eventType === "milestone_updated" &&
        !Object.hasOwn(row.record.payload, "completionTrail"),
    );
    assert.ok(legacy, "legacy milestone event is retained without a trail");
    const completion = rows.find(
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
    );
    assert.ok(completion, "completion event exists");
    const trail = completion.record.payload.completionTrail;
    assert.equal(trail.completionEventId, completion.id);
    assert.equal(trail.quests[0].status, "done");
    assert.equal(
      Object.hasOwn(trail.quests[0].decisions[0], "sequence"),
      false,
    );
    const acceptedEvent = rows.find(
      (row) => row.type === "run_event" && row.record.type === "accepted",
    );
    assert.equal(trail.quests[0].decisions[0].eventId, acceptedEvent.id);
    assert.equal(acceptedEvent.record.sequence, 1);
    assert.equal(trail.omitted.completedQuestCount, 0);
    assert.equal(trail.omitted.decisionCount, 0);
    assert.ok(
      Buffer.byteLength(JSON.stringify(completion.record.payload), "utf8") <=
        COMPLETION_TRAIL_MAX_BYTES,
    );
    const regrouped = join(root, "regrouped");
    const regroupedResult = await exportSyntheticCompletionTrailFixture(
      regrouped,
      {
        regroup: true,
      },
    );
    assert.equal(regroupedResult.counts.project_event, 5);
    const regroupedRows = (
      await readFile(join(regrouped, "records.jsonl"), "utf8")
    )
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const regroupedQuest = regroupedRows.find(
      (row) => row.type === "quest" && row.id === trail.quests[0].id,
    );
    assert.equal(regroupedQuest.record.projectId, null);
    const regroupedCompletion = regroupedRows.find(
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
    );
    assert.deepEqual(
      regroupedCompletion.record.payload.completionTrail.quests[0].membership,
      trail.quests[0].membership,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("completion trail validation rejects malformed or conflicting evidence", async () => {
  const root = await tempDirectory();
  try {
    const malformed = join(root, "malformed");
    await exportSyntheticCompletionTrailFixture(malformed);
    await mutateRecord(
      malformed,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail = null;
      },
    );
    await assert.rejects(
      () => validateBundle(malformed),
      /completionTrail must be an object/,
    );

    const missingQuest = join(root, "missing-quest");
    await exportSyntheticCompletionTrailFixture(missingQuest);
    await mutateRecord(
      missingQuest,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.quests[0].id =
          "00000000-0000-4000-8000-000000000001";
      },
    );
    await assert.rejects(
      () => validateBundle(missingQuest),
      /completion trail quest reference has wrong type/,
    );

    const missingArtifact = join(root, "missing-artifact");
    await exportSyntheticCompletionTrailFixture(missingArtifact);
    await rewriteRows(
      missingArtifact,
      (rows) =>
        rows
          .filter(
            (row) =>
              !(
                row.type === "artifact" &&
                row.id === "00000000-0000-4000-8000-00000000000b"
              ),
          )
          .map((row) => {
            if (row.type === "attachment")
              row.record.sourceRefs = row.record.sourceRefs.filter(
                (ref) => ref.type !== "artifact",
              );
            return row;
          }),
      (manifest) => {
        manifest.recordCounts.artifact -= 1;
        const attachment = manifest.attachments.find((row) =>
          row.sourceRefs?.some((ref) => ref.type === "artifact"),
        );
        attachment.sourceRefs = attachment.sourceRefs.filter(
          (ref) => ref.type !== "artifact",
        );
      },
    );
    await assert.doesNotReject(() => validateBundle(missingArtifact));

    const wrongRun = join(root, "wrong-run");
    await exportSyntheticCompletionTrailFixture(wrongRun);
    await mutateRecord(
      wrongRun,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.quests[0].decisions[0].runId =
          "00000000-0000-4000-8000-000000000099";
      },
    );
    await assert.rejects(
      () => validateBundle(wrongRun),
      /completion trail (run reference|decision identity) is broken/,
    );

    const missingDecisionRequest = join(root, "missing-decision-request");
    await exportSyntheticCompletionTrailFixture(missingDecisionRequest);
    await mutateRecord(
      missingDecisionRequest,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        delete record.payload.completionTrail.quests[0].decisions[0].requestId;
      },
    );
    await assert.rejects(
      () => validateBundle(missingDecisionRequest),
      /decision request presence is broken/,
    );

    const wrongDecisionRequest = join(root, "wrong-decision-request");
    await exportSyntheticCompletionTrailFixture(wrongDecisionRequest);
    await mutateRecord(
      wrongDecisionRequest,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.quests[0].decisions[0].requestId =
          "00000000-0000-4000-8000-000000000099";
      },
    );
    await assert.rejects(
      () => validateBundle(wrongDecisionRequest),
      /completion trail decision request is broken/,
    );

    const validRetry = join(root, "valid-retry");
    await exportSyntheticCompletionTrailFixture(validRetry);
    await mutateRecord(
      validRetry,
      (row) =>
        row.type === "run_event" && row.record.type === "changes_requested",
      (record) => {
        record.type = "retry_requested";
        record.payload.command = "retry";
      },
    );
    await assert.doesNotReject(() => validateBundle(validRetry));

    const brokenRetry = join(root, "broken-retry");
    await exportSyntheticCompletionTrailFixture(brokenRetry);
    await mutateRecord(
      brokenRetry,
      (row) =>
        row.type === "run_event" && row.record.type === "changes_requested",
      (record) => {
        record.type = "retry_requested";
        record.payload.command = "retry";
        record.payload.resultRunId = "00000000-0000-4000-8000-000000000008";
      },
    );
    await assert.rejects(
      () => validateBundle(brokenRetry),
      /run event retry reference is broken/,
    );

    const wrongMembership = join(root, "wrong-membership");
    await exportSyntheticCompletionTrailFixture(wrongMembership);
    await mutateRecord(
      wrongMembership,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        const quest = record.payload.completionTrail.quests[0];
        quest.id = "00000000-0000-4000-8000-000000000901";
        quest.membership.milestoneId = "00000000-0000-4000-8000-000000000099";
      },
    );
    await assert.rejects(
      () => validateBundle(wrongMembership),
      /completion trail historical membership is broken/,
    );

    const wrongArtifact = join(root, "wrong-artifact");
    await exportSyntheticCompletionTrailFixture(wrongArtifact);
    await mutateRecord(
      wrongArtifact,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.quests[0].acceptedArtifact.checksum =
          "0".repeat(64);
      },
    );
    await assert.rejects(
      () => validateBundle(wrongArtifact),
      /completion trail artifact identity is broken/,
    );

    const missingProvenance = join(root, "missing-provenance");
    await exportSyntheticCompletionTrailFixture(missingProvenance);
    await mutateRecord(
      missingProvenance,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.quests[0].provenance.sourceIds = [
          "00000000-0000-4000-8000-000000000099",
        ];
      },
    );
    await assert.doesNotReject(() => validateBundle(missingProvenance));

    const overQuestCap = join(root, "over-quest-cap");
    await exportSyntheticCompletionTrailFixture(overQuestCap);
    await mutateRecord(
      overQuestCap,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.quests = Array.from(
          { length: 25 },
          () => record.payload.completionTrail.quests[0],
        );
      },
    );
    await assert.rejects(
      () => validateBundle(overQuestCap),
      /retained quest limit/,
    );

    const overDecisionCap = join(root, "over-decision-cap");
    await exportSyntheticCompletionTrailFixture(overDecisionCap);
    await mutateRecord(
      overDecisionCap,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.quests[0].decisions = Array.from(
          { length: 9 },
          () => record.payload.completionTrail.quests[0].decisions[0],
        );
      },
    );
    await assert.rejects(
      () => validateBundle(overDecisionCap),
      /retained decision limit/,
    );

    const oversized = join(root, "oversized");
    await exportSyntheticCompletionTrailFixture(oversized);
    await mutateRecord(
      oversized,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        record.payload.completionTrail.checkpoint.lastDecision = "é".repeat(
          COMPLETION_TRAIL_MAX_BYTES,
        );
      },
    );
    await assert.rejects(
      () => validateBundle(oversized),
      /payload exceeds.*byte limit/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("trail timestamps preserve millisecond observations alongside exact canonical time", async () => {
  const root = await tempDirectory();
  const bundle = join(root, "observed-precision");
  const isAcceptedDecision = (row) =>
    row.type === "run_event" && row.record.type === "accepted";
  try {
    await exportSyntheticCompletionTrailFixture(bundle);
    await mutateRecord(
      bundle,
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
      (record) => {
        const [quest] = record.payload.completionTrail.quests;
        const [decision] = quest.decisions;
        decision.at = new Date(decision.at).toISOString();
        quest.acceptedArtifact.createdAt = new Date(
          quest.acceptedArtifact.createdAt,
        ).toISOString();
      },
    );
    await assert.doesNotReject(() => validateBundle(bundle));

    await mutateRecord(bundle, isAcceptedDecision, (record) => {
      record.createdAt = new Date(
        Date.parse(record.createdAt) + 1,
      ).toISOString();
    });
    await assert.rejects(
      () => validateBundle(bundle),
      /completion trail decision identity is broken/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("validator rejects duplicate keys, noncanonical bytes, BOM, CRLF, and altered checksums", async () => {
  const root = await tempDirectory();
  try {
    const cases = [
      [
        "duplicate-key",
        (bytes) => {
          const text = bytes.toString("utf8");
          return Buffer.from(
            text.replace('"record":', '"id":"duplicate","record":"'),
            "utf8",
          );
        },
        /duplicate JSON key|records file checksum/,
      ],
      [
        "noncanonical",
        (bytes) =>
          Buffer.from(bytes.toString("utf8").replace("\n", " \n"), "utf8"),
        /noncanonical JSON record/,
      ],
      [
        "bom",
        (bytes) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]),
        /BOM/,
      ],
      [
        "crlf",
        (bytes) =>
          Buffer.from(bytes.toString("utf8").replaceAll("\n", "\r\n"), "utf8"),
        /LF line endings/,
      ],
      [
        "nonfinite",
        (bytes) =>
          Buffer.from(
            bytes
              .toString("utf8")
              .replace('"estimateMinutes":20', '"estimateMinutes":NaN'),
            "utf8",
          ),
        /invalid JSON value|records file checksum/,
      ],
      [
        "record-checksum",
        (bytes) =>
          Buffer.from(
            bytes
              .toString("utf8")
              .replace(
                /recordSha256":"[a-f0-9]{64}/,
                `recordSha256":"${"0".repeat(64)}`,
              ),
            "utf8",
          ),
        /checksum mismatch/,
      ],
    ];
    for (const [name, mutate, message] of cases) {
      const bundle = join(root, name);
      await exportSyntheticFixture(bundle);
      await mutateRecords(bundle, mutate);
      await assert.rejects(() => validateBundle(bundle), message);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("validator binds review revisions and citation identities", async () => {
  const root = await tempDirectory();
  try {
    const badReview = join(root, "bad-review");
    await exportSyntheticFixture(badReview);
    await mutateRecord(
      badReview,
      (row) =>
        row.type === "attempt" &&
        row.record.reviewState === "changes_requested",
      (record) => {
        record.reviewDecisions[0].resultRunId = record.id;
      },
    );
    await assert.rejects(
      () => validateBundle(badReview),
      /review decision resultRunId is not a linked revision/,
    );

    const badCitation = join(root, "bad-citation");
    await exportSyntheticFixture(badCitation);
    await mutateRecord(
      badCitation,
      (row) => row.type === "artifact" && row.id.endsWith("00b"),
      (record) => {
        record.provenance.citations[0].sourceVersion += 1;
      },
    );
    await assert.rejects(
      () => validateBundle(badCitation),
      /citation source identity is broken/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("validator rejects cyclic attempt predecessors and citation marker drift after rehash", async () => {
  const root = await tempDirectory();
  try {
    const selfCycle = join(root, "self-cycle");
    await exportSyntheticFixture(selfCycle);
    await mutateRecord(
      selfCycle,
      (row) => row.type === "attempt" && row.record.reviewState === "accepted",
      (record) => {
        record.previousRunId = record.id;
      },
    );
    await assert.rejects(
      () => validateBundle(selfCycle),
      /attempt previousRunId chain is cyclic/,
    );

    const twoCycle = join(root, "two-cycle");
    await exportSyntheticFixture(twoCycle);
    await mutateRecord(
      twoCycle,
      (row) =>
        row.type === "attempt" &&
        row.record.reviewState === "changes_requested",
      (record) => {
        record.previousRunId = "00000000-0000-4000-8000-000000000009";
      },
    );
    await mutateRecord(
      twoCycle,
      (row) => row.type === "attempt" && row.record.reviewState === "accepted",
      (record) => {
        record.previousRunId = "00000000-0000-4000-8000-000000000008";
      },
    );
    await assert.rejects(
      () => validateBundle(twoCycle),
      /attempt previousRunId chain is cyclic/,
    );

    const badOffset = join(root, "bad-offset");
    await exportSyntheticFixture(badOffset);
    await mutateRecord(
      badOffset,
      (row) => row.type === "artifact" && row.id.endsWith("00b"),
      (record) => {
        record.provenance.citations[0].offset = 0;
      },
    );
    await assert.rejects(
      () => validateBundle(badOffset),
      /citation marker offset is broken/,
    );

    const badMarker = join(root, "bad-marker");
    await exportSyntheticFixture(badMarker);
    await mutateRecord(
      badMarker,
      (row) => row.type === "artifact" && row.id.endsWith("00b"),
      (record) => {
        record.provenance.citations[0].marker = "[source 2]";
      },
    );
    await assert.rejects(
      () => validateBundle(badMarker),
      /citation marker offset is broken/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("validator rejects unsafe attachment paths, changed bytes, and symlinks", async (t) => {
  const root = await tempDirectory();
  try {
    const unsafe = join(root, "unsafe");
    await exportSyntheticFixture(unsafe);
    const manifestPath = join(unsafe, "manifest.json");
    const manifestText = await readFile(manifestPath, "utf8");
    await writeFile(
      manifestPath,
      manifestText.replace(
        /attachments\/[a-f0-9]{64}/,
        "attachments/../escape",
      ),
      "utf8",
    );
    await assert.rejects(
      () => validateBundle(unsafe),
      /unsafe attachment path/,
    );

    const outsideRecords = join(root, "outside-records");
    await exportSyntheticFixture(outsideRecords);
    const outsideManifestPath = join(outsideRecords, "manifest.json");
    const outsideManifest = await readFile(outsideManifestPath, "utf8");
    await writeFile(
      outsideManifestPath,
      outsideManifest.replace(
        '"recordFile": "records.jsonl"',
        '"recordFile": "../records.jsonl"',
      ),
      "utf8",
    );
    await assert.rejects(
      () => validateBundle(outsideRecords),
      /manifest.recordFile must be records.jsonl/,
    );

    const outputTarget = await tempDirectory();
    const outputAlias = join(root, "output-alias");
    let outputAliasSupported = true;
    try {
      await symlink(outputTarget, outputAlias, "junction");
    } catch (error) {
      if (
        process.platform === "win32" &&
        ["EPERM", "EACCES"].includes(error?.code)
      ) {
        t.diagnostic(
          "output ancestor symlink creation is unavailable on this Windows host",
        );
        outputAliasSupported = false;
      } else {
        throw error;
      }
    }
    if (outputAliasSupported)
      await assert.rejects(
        () => exportSyntheticFixture(join(outputAlias, "bundle")),
        /symlink|junction/,
      );

    const changed = join(root, "changed");
    await exportSyntheticFixture(changed);
    const changedManifest = JSON.parse(
      await readFile(join(changed, "manifest.json"), "utf8"),
    );
    const attachmentPath = join(changed, changedManifest.attachments[0].path);
    await writeFile(attachmentPath, Buffer.from("changed bytes\n", "utf8"));
    await assert.rejects(
      () => validateBundle(changed),
      /attachment bytes checksum mismatch/,
    );

    const symlinkBundle = join(root, "symlink");
    await exportSyntheticFixture(symlinkBundle);
    const symlinkManifest = JSON.parse(
      await readFile(join(symlinkBundle, "manifest.json"), "utf8"),
    );
    const symlinkPath = join(
      symlinkBundle,
      symlinkManifest.attachments[0].path,
    );
    const outside = join(root, "outside.bin");
    await writeFile(outside, Buffer.from("outside\n", "utf8"));
    await rm(symlinkPath);
    let symlinkSupported = true;
    try {
      await symlink(outside, symlinkPath);
    } catch (error) {
      if (
        process.platform === "win32" &&
        ["EPERM", "EACCES"].includes(error?.code)
      ) {
        t.diagnostic("symlink creation is unavailable on this Windows host");
        symlinkSupported = false;
      } else {
        throw error;
      }
    }
    if (symlinkSupported)
      await assert.rejects(
        () => validateBundle(symlinkBundle),
        /symlink|junction/,
      );

    const parentSymlinkBundle = join(root, "symlink-parent");
    await exportSyntheticFixture(parentSymlinkBundle);
    const parentSymlinkPath = join(parentSymlinkBundle, "attachments");
    const outsideAttachments = await tempDirectory();
    await rm(parentSymlinkPath, { recursive: true });
    let parentSymlinkSupported = true;
    try {
      await symlink(outsideAttachments, parentSymlinkPath, "junction");
    } catch (error) {
      if (
        process.platform === "win32" &&
        ["EPERM", "EACCES"].includes(error?.code)
      ) {
        t.diagnostic(
          "attachment-parent symlink creation is unavailable on this Windows host",
        );
        parentSymlinkSupported = false;
      } else {
        throw error;
      }
    }
    if (parentSymlinkSupported)
      await assert.rejects(
        () => validateBundle(parentSymlinkBundle),
        /symlink|junction/,
      );

    const hardlinkBundle = join(root, "hardlink");
    await exportSyntheticFixture(hardlinkBundle);
    const hardlinkManifest = JSON.parse(
      await readFile(join(hardlinkBundle, "manifest.json"), "utf8"),
    );
    const hardlinkPath = join(
      hardlinkBundle,
      hardlinkManifest.attachments[0].path,
    );
    const outsideAttachment = join(root, "outside-attachment.bin");
    await writeFile(outsideAttachment, Buffer.from("outside\n", "utf8"));
    await rm(hardlinkPath);
    await link(outsideAttachment, hardlinkPath);
    await assert.rejects(() => validateBundle(hardlinkBundle), /hardlink/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
