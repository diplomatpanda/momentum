import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";

const run = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const cli = path.join(repo, "scripts", "vault", "pilot-preview.mjs");
const dryRun = path.join(repo, "scripts", "vault", "dry-run.mjs");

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
  const bytes = await readFile(privateOutput);
  const report = JSON.parse(bytes);
  assert.equal(
    JSON.parse(result.stdout).manifestChecksum,
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.ok(!report.source.files.some(({ path }) => path === ".pilot.json"));
  assert.deepEqual(report.review.explicitProjects, [
    "projects/Project Alpha.md",
  ]);
  assert.equal(report.review.writesPerformed, false);
  assert.deepEqual(report.review.scope, {
    projects: 1,
    tasks: 1,
    linkedNotes: 3,
    supportedAttachments: 1,
  });
  assert.equal(report.review.closure.length, 5);
  assert.ok(
    report.review.closure.some(
      (item) => item.relative === "projects/Project Alpha.md",
    ),
  );
  assert.ok(
    report.review.closure.every((item) => /^[0-9a-f]{64}$/.test(item.sha256)),
  );
  const portable = await readFile(portableOutput, "utf8");
  assert.doesNotMatch(portable, /Project Alpha|Shared Source|tiny\.png/);
});

test("M26 pilot preview repeats private and portable digests for the same scope", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-pilot-preview-repeat-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = path.resolve(fixture);
  const first = {
    privateOutput: path.join(root, "first-private.json"),
    portableOutput: path.join(root, "first-portable.json"),
  };
  const second = {
    privateOutput: path.join(root, "second-private.json"),
    portableOutput: path.join(root, "second-portable.json"),
  };
  const argsFor = (outputs) => [
    cli,
    "--snapshot",
    snapshot,
    "--project",
    "projects/Project Alpha.md",
    "--private-output",
    outputs.privateOutput,
    "--portable-output",
    outputs.portableOutput,
  ];
  const firstResult = await run(process.execPath, argsFor(first));
  const secondResult = await run(process.execPath, argsFor(second));
  assert.equal(
    createHash("sha256")
      .update(await readFile(first.privateOutput))
      .digest("hex"),
    createHash("sha256")
      .update(await readFile(second.privateOutput))
      .digest("hex"),
  );
  assert.equal(
    createHash("sha256")
      .update(await readFile(first.portableOutput))
      .digest("hex"),
    createHash("sha256")
      .update(await readFile(second.portableOutput))
      .digest("hex"),
  );
  assert.equal(firstResult.stdout, secondResult.stdout);
});

test("M26 pilot preview refuses implicit selection and output overwrite", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-pilot-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, "existing.json");
  await writeFile(output, "keep\n");
  await assert.rejects(
    run(process.execPath, [
      cli,
      "--snapshot",
      path.resolve(fixture),
      "--private-output",
      output,
      "--portable-output",
      path.join(root, "portable.json"),
    ]),
    /at-least-one-project-required/,
  );
  await assert.rejects(
    run(process.execPath, [
      cli,
      "--snapshot",
      path.resolve(fixture),
      "--project",
      "projects/Project Alpha.md",
      "--private-output",
      output,
      "--portable-output",
      path.join(root, "portable.json"),
    ]),
    /output-exists/,
  );
  assert.equal(await readFile(output, "utf8"), "keep\n");
});

test("M26 pilot preview rejects a symlinked parent and oversized selected file", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-pilot-preview-boundary-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = path.join(root, "snapshot");
  await cp(fixture, snapshot, { recursive: true });
  try {
    await symlink(
      path.join(snapshot, "projects"),
      path.join(snapshot, "alias"),
      "junction",
    );
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EINVAL")
      return t.skip("symlink creation unavailable");
    throw error;
  }
  const outputArgs = [
    "--snapshot",
    path.resolve(snapshot),
    "--private-output",
    path.join(root, "private.json"),
    "--portable-output",
    path.join(root, "portable.json"),
  ];
  await assert.rejects(async () => {
    try {
      await run(process.execPath, [
        cli,
        ...outputArgs,
        "--project",
        "alias/Project Alpha.md",
      ]);
    } catch (error) {
      assert.doesNotMatch(error.stderr, /Project Alpha|alias/);
      throw error;
    }
  }, /selected-project-not-regular/);
  const oversized = path.join(snapshot, "projects", "Oversized.md");
  await writeFile(oversized, Buffer.alloc(50 * 1024 * 1024 + 1, 65));
  await assert.rejects(
    run(process.execPath, [
      cli,
      ...outputArgs,
      "--project",
      "projects/Oversized.md",
    ]),
    /selected-project-not-regular/,
  );
});

test("M26 pilot preview admits only explicitly selected tasks, notes, and attachment", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-pilot-preview-explicit-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = path.join(root, "snapshot");
  await cp(fixture, snapshot, { recursive: true });
  const project = path.join(snapshot, "projects", "Project Alpha.md");
  await writeFile(
    project,
    "# Project Alpha\n\n- [ ] A first authored task\n- [ ] A second authored task\n- [ ] A third authored task\n",
  );
  const shared = path.join(snapshot, "notes", "Shared Source.md");
  await writeFile(
    shared,
    `${await readFile(shared, "utf8")}\nThis links back to [[../projects/Project Alpha]] and points to [[Outside Note]].\n`,
  );
  await writeFile(
    path.join(snapshot, "notes", "Outside Note.md"),
    "# Outside\n- [ ] This file must not be followed.\n",
  );

  const dryPrivate = path.join(root, "dry-private.json");
  const dryPortable = path.join(root, "dry-portable.json");
  await run(process.execPath, [
    dryRun,
    "--snapshot",
    path.resolve(snapshot),
    "--pilot",
    path.join(repo, "docs", "vault-audit", "pilot.json"),
    "--private-output",
    dryPrivate,
    "--portable-output",
    dryPortable,
  ]);
  const dryReport = JSON.parse(await readFile(dryPrivate, "utf8"));
  const authoredTasks = dryReport.records.filter(
    (record) =>
      record.kind === "task" &&
      record.sourcePath === "projects/Project Alpha.md",
  );
  assert.equal(authoredTasks.length, 3);
  const selectedTaskKeys = [authoredTasks[0].key, authoredTasks[2].key].sort();

  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  await assert.rejects(
    run(process.execPath, [
      cli,
      "--snapshot",
      snapshot,
      "--project",
      "projects/Project Alpha.md",
      "--task-key",
      selectedTaskKeys[0],
      "--source-note",
      "projects/PROJECT ALPHA.md",
      "--attachment",
      "attachments/tiny.png",
      "--private-output",
      privateOutput,
      "--portable-output",
      portableOutput,
    ]),
    /duplicate-explicit-pilot-path/,
  );
  await assert.rejects(
    run(process.execPath, [
      cli,
      "--snapshot",
      snapshot,
      "--project",
      "projects/Project Alpha.md",
      "--task-key",
      selectedTaskKeys[0],
      "--source-note",
      "notes/Embed Note.md",
      "--attachment",
      "attachments/tiny.png",
      "--private-output",
      privateOutput,
      "--portable-output",
      portableOutput,
    ]),
    /selected-note-not-linked/,
  );
  const result = await run(process.execPath, [
    cli,
    "--snapshot",
    path.resolve(snapshot),
    "--project",
    "projects/Project Alpha.md",
    "--task-key",
    selectedTaskKeys[0],
    "--task-key",
    selectedTaskKeys[1],
    "--source-note",
    "notes/Shared Source.md",
    "--source-note",
    "notes/Embed Note.md",
    "--attachment",
    "attachments/tiny.png",
    "--private-output",
    privateOutput,
    "--portable-output",
    portableOutput,
  ]);
  const report = JSON.parse(await readFile(privateOutput, "utf8"));
  assert.equal(JSON.parse(result.stdout).writesPerformed, false);
  assert.deepEqual(report.review.taskKeys, selectedTaskKeys);
  assert.equal(report.review.attachmentPath, "attachments/tiny.png");
  assert.deepEqual(report.review.scope, {
    projects: 1,
    tasks: 2,
    linkedNotes: 2,
    supportedAttachments: 1,
  });
  assert.equal(
    report.records.filter((record) => record.kind === "task").length,
    3,
  );
  assert.deepEqual(report.review.closure.map((item) => item.relative).sort(), [
    "attachments/tiny.png",
    "notes/Embed Note.md",
    "notes/Shared Source.md",
    "projects/Project Alpha.md",
  ]);
  assert.ok(
    report.review.closure.every(
      (item) =>
        item.relative !== "notes/Outside Note.md" &&
        item.relative !== "notes/nested/Shared Source.md",
    ),
  );
});
