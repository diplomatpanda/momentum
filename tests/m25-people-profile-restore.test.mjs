import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

import { encodePeopleProfile } from "../scripts/m25-people-profile.mjs";
import {
  publishPeopleProfileBundle,
  preparePeopleProfileRestore,
  readPeopleProfileBundle,
  runPeopleProfileRestoreCli,
  restorePeopleProfileToDisposable,
} from "../scripts/m25-people-profile-restore.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";

function bundle() {
  return encodePeopleProfile({
    personIds: [id],
    people: [
      {
        id,
        ownerKey: "local",
        requestId,
        displayName: "Synthetic Person",
        normalizedDisplayName: "synthetic person",
        organization: null,
        contactChannels: [],
        notes: "",
        version: 1,
        createdAt: "2026-11-23T12:00:00Z",
        updatedAt: "2026-11-23T12:00:00Z",
      },
    ],
    personVersions: [
      {
        id: versionId,
        ownerKey: "local",
        personId: id,
        version: 1,
        displayName: "Synthetic Person",
        normalizedDisplayName: "synthetic person",
        organization: null,
        contactChannels: [],
        notes: "",
        aliases: [],
        recordedAt: "2026-11-23T12:00:00Z",
      },
    ],
    sourceTuples: [],
    includePrivateContacts: false,
  });
}

async function createBundle(root) {
  const exportRoot = join(root, "exports");
  const assetRoot = join(root, "source-assets");
  const output = join(exportRoot, "people-v1");
  await mkdir(exportRoot, { mode: 0o700 });
  await mkdir(assetRoot, { mode: 0o700 });
  const result = await publishPeopleProfileBundle({
    profile: bundle(),
    exportRoot,
    output,
    assetRoot,
    generatedAt: "2026-11-24T12:00:00.000Z",
  });
  return { output, result };
}

test(
  "named People recovery validates and publishes privately before exposing its dry run",
  { skip: process.platform !== "linux" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m25-people-publish-"));
    try {
      const { output, result } = await createBundle(root);
      assert.equal(result.mode, "exported");
      const parsed = await readPeopleProfileBundle(output);
      assert.equal(parsed.profile.id, "m25.people-recovery");
      const plan = await preparePeopleProfileRestore(output);
      assert.equal(
        plan.transactionSetting,
        "momentum.follow_up_writer=m25_restore",
      );
      assert.deepEqual(
        plan.rows.map(({ type }) => type),
        ["person", "person_version"],
      );
      const dryRun = await runPeopleProfileRestoreCli([
        "--people",
        "--dry-run",
        "--bundle",
        output,
      ]);
      assert.equal(dryRun.recordsSha256, result.recordsSha256);

      const file = join(output, "manifest.json");
      const manifest = JSON.parse(await readFile(file, "utf8"));
      manifest.recordCounts.person++;
      await writeFile(file, JSON.stringify(manifest));
      await assert.rejects(() => preparePeopleProfileRestore(output), {
        code: "invalid_manifest",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("named People restore rejects relative bundle paths", async () => {
  await assert.rejects(() => readPeopleProfileBundle("bundle.json"), {
    code: "invalid_bundle_path",
  });
});

test(
  "named People recovery restores and replays only exact attested destination state",
  { skip: process.platform !== "linux" || !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await mkdtemp(join(tmpdir(), "m25-people-roundtrip-"));
    try {
      const { output, result } = await createBundle(root);
      await withDisposableDatabase(
        "momentum_m20_people_roundtrip",
        async (db) => {
          const restore = () =>
            restorePeopleProfileToDisposable({
              sandbox: db.restoreSandbox,
              bundleDirectory: output,
              assetRoot: db.assetRoot,
            });
          assert.equal((await restore()).recordsSha256, result.recordsSha256);
          assert.equal((await restore()).mode, "replay");
          await db.sql`UPDATE people SET notes='Conflicting synthetic revision' WHERE id=${id}`;
          await assert.rejects(() => restore(), { code: "history_linkage" });
          assert.equal(
            (await db.sql`SELECT 1 FROM person_versions WHERE id=${versionId}`)
              .length,
            1,
          );
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
