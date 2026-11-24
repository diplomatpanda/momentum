import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { encodePeopleProfile } from "../scripts/m25-people-profile.mjs";
import {
  publishPeopleProfileBundle,
  preparePeopleProfileRestore,
  readPeopleProfileBundle,
  runPeopleProfileRestoreCli,
} from "../scripts/m25-people-profile-restore.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";

function bundle() {
  return encodePeopleProfile({
    personIds: [id],
    people: [{ id, ownerKey: "local", requestId, displayName: "Synthetic Person", normalizedDisplayName: "synthetic person", organization: null, contactChannels: [], notes: "", version: 1, createdAt: "2026-11-23T12:00:00Z", updatedAt: "2026-11-23T12:00:00Z" }],
    personVersions: [{ id: versionId, ownerKey: "local", personId: id, version: 1, displayName: "Synthetic Person", normalizedDisplayName: "synthetic person", organization: null, contactChannels: [], notes: "", aliases: [], recordedAt: "2026-11-23T12:00:00Z" }],
    sourceTuples: [],
    includePrivateContacts: false,
  });
}

test("named People restore validates a bundle before returning the attested plan", async () => {
  const root = await mkdtemp(join(process.env.TEMP ?? process.cwd(), "m25-people-restore-"));
  try {
    const path = join(root, "bundle.json");
    await writeFile(path, `${JSON.stringify(bundle())}\n`, "utf8");
    const loaded = await readPeopleProfileBundle(path);
    assert.equal(loaded.profile.id, "m25.people-recovery");
    const plan = await preparePeopleProfileRestore(path);
    assert.equal(plan.transactionSetting, "momentum.follow_up_writer=m25_restore");
    assert.deepEqual(plan.rows.map(({ type }) => type), ["person", "person_version"]);
    const dryRun = await runPeopleProfileRestoreCli(["--people", "--dry-run", "--bundle", path]);
    assert.equal(dryRun.mode, "dry-run");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("named People restore rejects relative bundle paths", async () => {
  await assert.rejects(() => readPeopleProfileBundle("bundle.json"), { code: "invalid_bundle_path" });
});

test("People profile publish uses an atomic owner-export destination", { skip: process.platform !== "linux" }, async () => {
  const root = await mkdtemp(join(process.env.TEMP ?? process.cwd(), "m25-people-publish-"));
  try {
    const exportRoot = join(root, "exports");
    const assetRoot = join(root, "assets");
    const output = join(exportRoot, "people-v1");
    await (await import("node:fs/promises")).mkdir(exportRoot);
    await (await import("node:fs/promises")).mkdir(assetRoot);
    const result = await publishPeopleProfileBundle({ profile: bundle(), exportRoot, output, assetRoot, generatedAt: "2026-11-24T12:00:00.000Z", sourceMigrations: ["0021_people_identity", "0024_people_interactions"] });
    assert.equal(result.mode, "exported");
    const restored = await readPeopleProfileBundle(output);
    assert.equal(restored.profile.id, "m25.people-recovery");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
