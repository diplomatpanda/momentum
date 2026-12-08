import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildRestorePlan } from "../scripts/m20-restore.mjs";
import {
  HABIT_SCHEMA_VERSION,
  canonicalJson,
  makeRecords,
  manifestFor,
  sha256,
  validateCanonicalRows,
} from "../scripts/m20-export.mjs";

const id = (suffix) => `00000000-0000-4000-8000-0000000000${suffix}`;
const timestamp = "2026-01-01T00:00:00.000000Z";

function habitFixture() {
  return {
    generatedAt: timestamp,
    projects: [],
    contentItems: [],
    milestones: [],
    quests: [],
    prerequisites: [],
    sourceLinks: [],
    projectEvents: [],
    companions: [],
    attempts: [],
    runEvents: [],
    artifacts: [],
    attachments: [],
    habits: [
      {
        id: id("01"),
        requestId: id("02"),
        title: "Read",
        weekdays: ["MO", "WE", "FR"],
        state: "archived",
        archivedAt: timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
        version: 2,
      },
    ],
    habitCheckIns: [
      {
        id: id("03"),
        habitId: id("01"),
        checkInDate: "2026-01-02",
        completed: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        version: 1,
      },
    ],
  };
}

function portableManifest(fixture, rows) {
  return manifestFor(fixture, rows, "0".repeat(64), {
    schemaVersion: HABIT_SCHEMA_VERSION,
  });
}

test("habit records use a separate v4 portable record family", () => {
  const fixture = habitFixture();
  const rows = makeRecords(fixture, { schemaVersion: HABIT_SCHEMA_VERSION });
  const manifest = portableManifest(fixture, rows);
  const result = validateCanonicalRows(rows, manifest);

  assert.deepEqual(
    rows.map((row) => row.type),
    ["habit", "habit_check_in"],
  );
  assert.deepEqual(result.counts.habit, 1);
  assert.deepEqual(result.counts.habit_check_in, 1);
  assert.deepEqual(rows[1].record.habitId, rows[0].id);
  assert.equal(manifest.schemaVersion, HABIT_SCHEMA_VERSION);
  assert.deepEqual(manifest.recordOrder.slice(-2), ["habit", "habit_check_in"]);
});

test("habit records preserve archived state and reject broken or duplicate check-ins", () => {
  const fixture = habitFixture();
  const rows = makeRecords(fixture, { schemaVersion: HABIT_SCHEMA_VERSION });
  const manifest = portableManifest(fixture, rows);
  assert.equal(rows[0].record.state, "archived");
  assert.equal(rows[0].record.archivedAt, timestamp);

  const broken = rows.map((row) => ({ ...row, record: { ...row.record } }));
  broken[1].record.habitId = id("99");
  broken[1].recordSha256 = sha256(
    canonicalJson({
      type: broken[1].type,
      id: broken[1].id,
      record: broken[1].record,
    }),
  );
  assert.throws(
    () => validateCanonicalRows(broken, manifest),
    /habit check-in reference is broken/,
  );

  const duplicate = rows.concat({
    ...rows[1],
    id: id("05"),
    record: { ...rows[1].record, id: id("05") },
  });
  duplicate[2].recordSha256 = "";
  duplicate[2].recordSha256 = rows[1].recordSha256;
  assert.throws(
    () =>
      validateCanonicalRows(duplicate, {
        ...manifest,
        recordCounts: { ...manifest.recordCounts, habit_check_in: 2 },
      }),
    /checksum mismatch|duplicate habit check-in date/,
  );

  assert.equal(canonicalJson(rows[0].record.weekdays), '["MO","WE","FR"]');
});

test("v4 restore plans put habits before their check-in rows", async () => {
  const fixture = habitFixture();
  const rows = makeRecords(fixture, { schemaVersion: HABIT_SCHEMA_VERSION });
  const recordsBytes = Buffer.from(
    `${rows.map((row) => canonicalJson(row)).join("\n")}\n`,
  );
  const manifest = manifestFor(fixture, rows, sha256(recordsBytes), {
    schemaVersion: HABIT_SCHEMA_VERSION,
  });
  const root = await mkdtemp(join(tmpdir(), "momentum-habit-portable-"));
  try {
    await mkdir(join(root, "attachments"));
    await writeFile(join(root, "records.jsonl"), recordsBytes);
    await writeFile(
      join(root, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    const plan = await buildRestorePlan(root);
    assert.equal(plan.habits, true);
    assert.deepEqual(plan.restoreOrder.slice(0, 2), [
      "habit",
      "habit_check_in",
    ]);
    assert.equal(plan.orderedRows[0].type, "habit");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
