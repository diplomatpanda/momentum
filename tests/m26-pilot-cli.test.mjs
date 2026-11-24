import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";

const run = promisify(execFile);
const script = join(process.cwd(), "scripts", "m26-pilot.mjs");

test("M26 owner CLI emits a pinned synthetic review and follow-up receipt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "momentum-m26-cli-"));
  try {
    const preview = join(directory, "preview.json");
    const approved = join(directory, "approved.json");
    const first = await run(process.execPath, [
      "--experimental-strip-types",
      script,
      "preview",
      "--output",
      preview,
    ]);
    assert.match(first.stdout, /awaiting-owner-review/);
    const document = JSON.parse(await readFile(preview, "utf8"));
    assert.equal(document.syntheticOnly, true);
    assert.equal(document.entryCount, 10);
    assert.equal(document.unresolvedCount, 2);
    await run(process.execPath, [
      "--experimental-strip-types",
      script,
      "approve",
      "--review",
      preview,
      "--output",
      approved,
    ]);
    const receipt = JSON.parse(await readFile(approved, "utf8"));
    assert.equal(receipt.action, "approve");
    assert.equal(receipt.priorAction, "preview");
    assert.equal(receipt.batch.id, document.batch.id);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("M26 owner CLI rejects repository-local output paths", async () => {
  await assert.rejects(
    run(process.execPath, [
      "--experimental-strip-types",
      script,
      "preview",
      "--output",
      join(process.cwd(), "m26-review.json"),
    ]),
    /output must be outside the repository/,
  );
});
