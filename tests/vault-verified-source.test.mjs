import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  readVerifiedSource,
  VerifiedSourceError,
} from "../scripts/vault/verified-source.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("shared verified source reader rejects symlinked ancestors", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-source-root-"));
  const outside = await mkdtemp(
    path.join(os.tmpdir(), "momentum-source-outside-"),
  );
  const bytes = Buffer.from("source bytes");
  const filename = path.join(outside, "note.md");
  try {
    await writeFile(filename, bytes);
    await symlink(outside, path.join(root, "linked"), "junction");
    await assert.rejects(
      () =>
        readVerifiedSource(root, {
          sourcePath: "linked/note.md",
          sourceChecksum: digest(bytes),
        }),
      (error) =>
        error instanceof VerifiedSourceError &&
        error.code === "source-path-symlink",
    );
    assert.deepEqual(await readFile(filename), bytes);
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") return;
    throw error;
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("shared verified source reader detects byte drift", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-source-drift-"));
  const filename = path.join(root, "note.md");
  const original = Buffer.from("original");
  try {
    await writeFile(filename, original);
    await assert.rejects(
      () =>
        readVerifiedSource(root, {
          sourcePath: "note.md",
          sourceChecksum: digest(Buffer.from("different")),
        }),
      (error) =>
        error instanceof VerifiedSourceError &&
        error.code === "source-checksum-mismatch",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
