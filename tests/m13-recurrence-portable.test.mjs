import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSyntheticRecurrenceProfileFixture,
  serializeRecurrenceProfile,
} from "../scripts/m13-recurrence-profile.mjs";
import {
  buildRecurrenceBundle,
  validateRecurrenceBundle,
} from "../scripts/m13-recurrence-portable.mjs";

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

test("recurrence bundles require ordinary files at every named entry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "momentum-m13-portable-"));
  try {
    await writeBundle(directory);
    const profile = join(directory, "recurrence-profile.json");
    await rm(profile);
    await mkdir(profile);
    await assert.rejects(validateRecurrenceBundle(directory), {
      code: "invalid_bundle",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
