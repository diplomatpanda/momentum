import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";

const run = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const cli = path.join(repo, "scripts", "vault", "pilot-preview.mjs");

test("M26 pilot preview uses explicit projects and emits a private source closure", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-pilot-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = path.join(root, "snapshot");
  await cp(fixture, snapshot, { recursive: true });
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  const result = await run(process.execPath, [
    cli,
    "--snapshot",
    path.resolve(snapshot),
    "--project",
    "projects/Project Alpha.md",
    "--private-output",
    privateOutput,
    "--portable-output",
    portableOutput,
  ]);
  assert.match(result.stdout, /"writesPerformed":false/);
  assert.doesNotMatch(result.stdout, /Project Alpha|tiny\.png|snapshot/);
  const report = JSON.parse(await readFile(privateOutput, "utf8"));
  assert.deepEqual(report.review.explicitProjects, ["projects/Project Alpha.md"]);
  assert.equal(report.review.writesPerformed, false);
  assert.equal(report.review.closure.length, 4);
  assert.ok(report.review.closure.some((item) => item.relative === "projects/Project Alpha.md"));
  assert.ok(report.review.closure.every((item) => /^[0-9a-f]{64}$/.test(item.sha256)));
  const portable = await readFile(portableOutput, "utf8");
  assert.doesNotMatch(portable, /Project Alpha|Shared Source|tiny\.png/);
});

test("M26 pilot preview refuses implicit selection and output overwrite", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-pilot-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, "existing.json");
  await writeFile(output, "keep\n");
  await assert.rejects(
    run(process.execPath, [cli, "--snapshot", path.resolve(fixture), "--private-output", output, "--portable-output", path.join(root, "portable.json")]),
    /at-least-one-project-required/,
  );
  await assert.rejects(
    run(process.execPath, [cli, "--snapshot", path.resolve(fixture), "--project", "projects/Project Alpha.md", "--private-output", output, "--portable-output", path.join(root, "portable.json")]),
    /output-exists/,
  );
  assert.equal(await readFile(output, "utf8"), "keep\n");
});
