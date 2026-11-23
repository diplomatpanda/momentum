import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSyntheticRecurrenceProfileFixture,
  readRecurrenceProfileFromDatabase,
  serializeRecurrenceProfile,
} from "../scripts/m13-recurrence-profile.mjs";
import {
  buildRecurrenceBundle,
  restoreRecurrenceBundle,
  validateRecurrenceBundle,
} from "../scripts/m13-recurrence-portable.mjs";
import { withRecurrenceDatabase } from "./m13-recurrence-fixture.mjs";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

async function writeBundle(
  directory,
  profile = createSyntheticRecurrenceProfileFixture(),
) {
  const portableProfile = structuredClone(profile);
  for (const wrapper of portableProfile.records.filter(
    (row) => row.type === "recurrence_occurrence",
  )) {
    const workspace = wrapper.record.workspace;
    for (const project of [
      workspace.generatedProject,
      workspace.targetProject,
    ]) {
      if (project) {
        project.priority ??= 0;
        project.targetStartDate ??= null;
        project.targetEndDate ??= null;
      }
    }
    for (const quest of [
      workspace.generatedQuest,
      ...(workspace.generatedChildren ?? []),
    ]) {
      if (quest) {
        quest.parentQuestId ??= null;
        quest.milestoneId ??= null;
        quest.priority ??= 0;
        quest.targetStartDate ??= null;
        quest.targetEndDate ??= null;
      }
    }
    workspace.targetProject ??= null;
    workspace.contentItems ??= [];
    workspace.projectEvents ??= [];
    workspace.questEvents ??= [];
    workspace.sourceLinks ??= [];
  }
  const bundle = buildRecurrenceBundle(portableProfile, {
    generatedAt: "2026-03-05T00:00:00.000Z",
  });
  await writeFile(
    join(directory, "manifest.json"),
    `${JSON.stringify(bundle.manifest, null, 2)}\n`,
  );
  await writeFile(
    join(directory, "recurrence-profile.json"),
    serializeRecurrenceProfile(portableProfile),
  );
  await writeFile(join(directory, "records.jsonl"), bundle.recordsText);
  return bundle;
}

test("recurrence portable bundles validate canonical records and reject tampering", async () => {
  const directory = await mkdtemp(join(tmpdir(), "momentum-m13-portable-"));
  try {
    const bundle = await writeBundle(directory);
    const validated = await validateRecurrenceBundle(directory);
    assert.equal(
      validated.manifest.recordsSha256,
      bundle.manifest.recordsSha256,
    );
    await writeFile(
      join(directory, "records.jsonl"),
      `${bundle.recordsText}tampered\n`,
    );
    await assert.rejects(
      () => validateRecurrenceBundle(directory),
      (error) => error.code === "records_mismatch",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recurrence portable bundles reject unlisted files before database access", async () => {
  const directory = await mkdtemp(join(tmpdir(), "momentum-m13-portable-"));
  try {
    await writeBundle(directory);
    await writeFile(join(directory, "unexpected.txt"), "nope");
    await assert.rejects(
      () => validateRecurrenceBundle(directory),
      (error) => error.code === "invalid_bundle",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "recurrence restore writes the complete closure atomically and exact replay is safe",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "momentum-m13-portable-"));
    try {
      await writeBundle(directory);
      await withRecurrenceDatabase(
        "momentum_m20_recur_portable",
        async ({ sql, restoreSandbox }) => {
          const first = await restoreRecurrenceBundle({
            sandbox: restoreSandbox,
            bundleDirectory: directory,
          });
          assert.equal(first.restored, true);
          const counts = await sql`
          SELECT
            (SELECT count(*) FROM project_templates) AS project_templates,
            (SELECT count(*) FROM quest_templates) AS quest_templates,
            (SELECT count(*) FROM recurrences) AS recurrences,
            (SELECT count(*) FROM recurrence_occurrences) AS occurrences,
            (SELECT count(*) FROM recurrence_receipts) AS receipts,
            (SELECT count(*) FROM recurrence_events) AS events,
            (SELECT count(*) FROM projects WHERE recurrence_id IS NOT NULL) AS generated_projects,
            (SELECT count(*) FROM quests WHERE recurrence_id IS NOT NULL) AS generated_quests
        `;
          assert.deepEqual(
            Object.values(counts[0]).map(Number),
            [1, 1, 1, 1, 1, 1, 1, 1],
          );
          const currentProfile = await readRecurrenceProfileFromDatabase(sql, {
            recurrenceId: "00000000-0000-4000-8000-000000000003",
          });
          const replayDirectory = await mkdtemp(
            join(tmpdir(), "momentum-m13-replay-"),
          );
          await writeBundle(replayDirectory, currentProfile);
          const replay = await restoreRecurrenceBundle({
            sandbox: restoreSandbox,
            bundleDirectory: replayDirectory,
          });
          assert.equal(replay.mode, "replay");
          await sql`UPDATE recurrences SET state='paused' WHERE id='00000000-0000-4000-8000-000000000003'`;
          await assert.rejects(
            () =>
              restoreRecurrenceBundle({
                sandbox: restoreSandbox,
                bundleDirectory: replayDirectory,
              }),
            (error) => error.code === "destination_conflict",
          );
          await rm(replayDirectory, { recursive: true, force: true });
        },
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
