import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  openVaultArchiveSource,
  publishVaultArchive,
  readVaultArchive,
  restoreVaultArchive,
  verifyVaultArchive,
} from "../scripts/vault/archive-store.mjs";

const cli = fileURLToPath(
  new URL("../scripts/vault/archive-copy.mjs", import.meta.url),
);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "momentum-m26-archive-"));
  const snapshot = join(root, "snapshot");
  await mkdir(join(snapshot, "nested"), { recursive: true });
  await writeFile(join(snapshot, "actual.md"), "source bytes\n");
  await writeFile(join(snapshot, "nested", "copy.txt"), "source bytes\n");
  const files = [];
  for (const path of ["actual.md", "nested/copy.txt"]) {
    const bytes = await readFile(join(snapshot, ...path.split("/")));
    files.push({
      path,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  const acquisition = {
    version: 1,
    files,
    fingerprint: createHash("sha256")
      .update(JSON.stringify(files))
      .digest("hex"),
  };
  const index = {
    version: 1,
    files: files.map(({ path }) => ({ path, family: "notes" })),
  };
  return { root, snapshot, acquisition, index };
}

test("M26 archive publishes, verifies, deduplicates and safely replays", async () => {
  const data = await fixture();
  const archive = join(data.root, "vault-source-copy");
  try {
    const first = await publishVaultArchive({
      snapshot: data.snapshot,
      acquisition: data.acquisition,
      index: data.index,
      out: archive,
    });
    assert.equal(first.mode, "published");
    assert.deepEqual(await verifyVaultArchive(archive), {
      mode: "verified",
      fingerprint: data.acquisition.fingerprint,
      files: 2,
      linkedFiles: 0,
      bytes: 26,
    });
    const manifest = await readVaultArchive(archive);
    assert.equal(manifest.files.length, 2);
    assert.equal(manifest.files[0].path, "actual.md");
    assert.equal(
      manifest.files[0].id,
      createHash("sha256").update("actual.md").digest("hex"),
    );
    const blobs = await (
      await import("node:fs/promises")
    ).readdir(join(archive, "blobs"));
    assert.equal(
      blobs.length,
      1,
      "identical source bytes use one content-addressed blob",
    );
    const copy = manifest.files.find((file) => file.path === "nested/copy.txt");
    assert.ok(copy);
    const handle = await openVaultArchiveSource(archive, copy);
    assert.equal((await handle.stat()).size, 13);
    await handle.close();
    await assert.rejects(
      () => openVaultArchiveSource(archive, { ...copy, size: 12 }),
      /source is not declared/,
    );
    const blob = join(archive, "blobs", copy.sha256);
    await writeFile(blob, "tamper bytes\n");
    await assert.rejects(
      () => openVaultArchiveSource(archive, copy),
      /changed or does not match/,
    );
    await writeFile(blob, "source bytes\n");
    await writeFile(join(data.snapshot, "actual.md"), "tamper bytes\n");
    await assert.rejects(
      () =>
        publishVaultArchive({
          snapshot: data.snapshot,
          acquisition: data.acquisition,
          index: data.index,
          out: archive,
        }),
      /checksum|match acquisition/,
    );
    await writeFile(join(data.snapshot, "actual.md"), "source bytes\n");
    assert.equal(
      (
        await publishVaultArchive({
          snapshot: data.snapshot,
          acquisition: data.acquisition,
          index: data.index,
          out: archive,
        })
      ).mode,
      "replay",
    );
  } finally {
    await rm(data.root, { recursive: true, force: true });
  }
});

test("M26 archive restores only into a nonexistent destination", async () => {
  const data = await fixture();
  const archive = join(data.root, "archive");
  const restored = join(data.root, "restored");
  try {
    await publishVaultArchive({
      snapshot: data.snapshot,
      acquisition: data.acquisition,
      index: data.index,
      out: archive,
    });
    assert.equal(
      (await restoreVaultArchive({ archive, out: restored })).mode,
      "restored",
    );
    assert.equal(
      await readFile(join(restored, "manifest.json"), "utf8"),
      await readFile(join(archive, "manifest.json"), "utf8"),
    );
    await assert.rejects(
      () => restoreVaultArchive({ archive, out: restored }),
      /must not already exist/,
    );
  } finally {
    await rm(data.root, { recursive: true, force: true });
  }
});

test("M26 archive rejects traversal and reports generic CLI failures", async () => {
  const data = await fixture();
  const archive = join(data.root, "archive");
  try {
    const bad = {
      ...data.acquisition,
      files: [
        { ...data.acquisition.files[0], path: "../outside.md" },
        data.acquisition.files[1],
      ],
    };
    await assert.rejects(
      () =>
        publishVaultArchive({
          snapshot: data.snapshot,
          acquisition: bad,
          index: data.index,
          out: archive,
        }),
      /path/,
    );
    const result = spawnSync(
      process.execPath,
      [cli, "verify", "--archive", join(data.root, "missing")],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout || "{}"), {});
    assert.deepEqual(JSON.parse(result.stderr), {
      error: "vault_archive_failed",
    });
  } finally {
    await rm(data.root, { recursive: true, force: true });
  }
});

test("M26 archive refuses symlinked and hard-linked source files when the platform permits them", async () => {
  const data = await fixture();
  try {
    const linked = join(data.snapshot, "linked.md");
    try {
      await symlink(join(data.snapshot, "actual.md"), linked);
      await assert.rejects(
        () =>
          publishVaultArchive({
            snapshot: data.snapshot,
            acquisition: data.acquisition,
            index: data.index,
            out: join(data.root, "symlink-archive"),
          }),
        /symbolic/,
      );
      await rm(linked, { force: true });
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) throw error;
    }
    const hardlink = join(data.snapshot, "hardlink.md");
    try {
      await link(join(data.snapshot, "actual.md"), hardlink);
      const acquisition = {
        ...data.acquisition,
        files: [
          ...data.acquisition.files,
          { ...data.acquisition.files[0], path: "hardlink.md" },
        ],
      };
      acquisition.fingerprint = createHash("sha256")
        .update(JSON.stringify(acquisition.files))
        .digest("hex");
      const index = {
        version: 1,
        files: [...data.index.files, { path: "hardlink.md", family: "notes" }],
      };
      await assert.rejects(
        () =>
          publishVaultArchive({
            snapshot: data.snapshot,
            acquisition,
            index,
            out: join(data.root, "hardlink-archive"),
          }),
        /immutable regular/,
      );
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) throw error;
    }
  } finally {
    await rm(data.root, { recursive: true, force: true });
  }
});
