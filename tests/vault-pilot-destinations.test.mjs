import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  cp,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { withReviewedPilot } from "../scripts/vault/pilot-source.mjs";
import { materializePilotDestinations } from "../scripts/vault/pilot-destinations.mjs";

const run = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const cli = path.join(repo, "scripts", "vault", "pilot-preview.mjs");

async function preview(root, snapshot = fixture, selection = []) {
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  const result = await run(process.execPath, [
    cli,
    "--snapshot",
    snapshot,
    "--project",
    "projects/Project Alpha.md",
    "--private-output",
    privateOutput,
    "--portable-output",
    portableOutput,
    ...selection,
  ]);
  return {
    privateOutput,
    manifestChecksum: JSON.parse(result.stdout).manifestChecksum,
  };
}

test("reviewed task selection preserves both source notes and projects only the named tasks", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-explicit-task-plan-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = path.join(root, "snapshot");
  const source = "notes/Shared Source.md";
  const projectSource = "projects/Project Alpha.md";
  await cp(fixture, snapshot, { recursive: true });
  await appendFile(
    path.join(snapshot, projectSource),
    "\n- [ ] Alternate project task\n- [ ] Keep this project task in source\n",
  );
  await appendFile(
    path.join(snapshot, source),
    "\n- [ ] Review only this task ^reviewed\n- [ ] Keep this task in source\n- [x] Keep this finished task in source\n",
  );
  const manifest = path.join(root, "full-fixture.json");
  await run(process.execPath, [
    path.join(repo, "scripts", "vault", "dry-run.mjs"),
    "--snapshot",
    snapshot,
    "--pilot",
    path.join(repo, "docs", "vault-audit", "pilot.json"),
    "--private-output",
    manifest,
    "--portable-output",
    path.join(root, "full-fixture-aggregate.json"),
  ]);
  const records = JSON.parse(await readFile(manifest)).records;
  const chosen = records.find(
    (record) =>
      record.kind === "task" && record.task.text === "Review only this task",
  );
  assert.ok(chosen);
  const projectTask = records.find(
    (record) =>
      record.kind === "task" && record.task.text === "Alternate project task",
  );
  assert.ok(projectTask);
  const { privateOutput, manifestChecksum } = await preview(root, snapshot, [
    "--task-key",
    chosen.key,
    "--task-key",
    projectTask.key,
    "--source-note",
    source,
    "--source-note",
    "notes/Embed Note.md",
    "--attachment",
    "attachments/tiny.png",
  ]);
  const projection = await withReviewedPilot(
    {
      snapshot,
      manifestFile: privateOutput,
      manifestChecksum,
    },
    materializePilotDestinations,
  );
  const quests = projection.entries.filter(
    ({ entryKind }) => entryKind === "quest",
  );
  assert.deepEqual(
    quests.map(({ sourceKey }) => sourceKey).sort(),
    [chosen.key, projectTask.key].sort(),
  );
  const project = projection.entries.find(
    ({ entryKind }) => entryKind === "project",
  );
  for (const quest of quests) {
    const origin = projection.entries.find(
      ({ entryKind, sourcePath }) =>
        entryKind === "note" && sourcePath === quest.sourcePath,
    );
    assert.equal(quest.mapping.projectId, project.destinationId);
    assert.equal(quest.mapping.libraryLinks.length, 1);
    assert.equal(
      quest.mapping.libraryLinks[0].sourceItemId,
      origin.destinationId,
    );
    assert.equal(
      projection.sourceBodies[origin.sourceKey],
      await readFile(path.join(snapshot, quest.sourcePath), "utf8"),
    );
  }
  assert.equal(
    projection.entries.filter(({ entryKind }) => entryKind === "attachment")
      .length,
    1,
  );
});

test("pilot destinations materialize bounded canonical records, links, and one attachment", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-pilot-destinations-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateOutput, manifestChecksum } = await preview(root);
  const result = await withReviewedPilot(
    {
      snapshot: fixture,
      manifestFile: privateOutput,
      manifestChecksum,
    },
    (input) => materializePilotDestinations(input),
  );
  assert.equal(result.writerAuthorized, false);
  assert.deepEqual(result.counts, {
    projects: 1,
    notes: 4,
    quests: 1,
    links: 5,
    attachments: 1,
  });
  assert.equal(result.entries.length, 12);
  assert.deepEqual(
    result.entries.map(({ sequence }) => sequence),
    [...Array(result.entries.length)].map((_, index) => index + 1),
  );
  assert.ok(
    result.entries.every(
      (entry) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          entry.id,
        ) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          entry.requestId,
        ) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          entry.destinationId,
        ),
    ),
  );
  const project = result.entries.find((entry) => entry.entryKind === "project");
  const quest = result.entries.find((entry) => entry.entryKind === "quest");
  assert.equal(project.mapping.libraryLinks.length, 4);
  assert.equal(quest.mapping.libraryLinks.length, 4);
  assert.ok(
    quest.mapping.libraryLinks.every(
      (link) => link.questId === quest.destinationId,
    ),
  );
  assert.ok(
    quest.mapping.libraryLinks.every(
      (link) => !Object.hasOwn(link, "projectId"),
    ),
  );
  assert.ok(
    result.entries.some(
      (entry) =>
        entry.entryKind === "attachment" &&
        entry.destinationKind === "content-item-attachment" &&
        entry.mapping.blobPath === "attachments/tiny.png" &&
        entry.mapping.detectedMediaType === "image/png",
    ),
  );
  assert.equal(Object.keys(result.sourceBodies).length, 4);
  assert.match(
    result.sourceBodies["note:path:notes/embed note.md:original-note"],
    /Embed Note/,
  );
  assert.ok(
    result.entries
      .filter((entry) => entry.entryKind === "quest")
      .every((entry) => entry.sourcePath === "projects/Project Alpha.md"),
  );
});

test("pilot source binds the reviewed bytes to the private acquisition", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-pilot-acquisition-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshot = path.join(root, "snapshot");
  await cp(fixture, snapshot, { recursive: true });
  const { privateOutput, manifestChecksum } = await preview(root, snapshot);
  const manifest = JSON.parse(await readFile(privateOutput));
  const files = manifest.review.closure.map(({ relative, size, sha256 }) => ({
    path: relative,
    size,
    sha256,
  }));
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex");
  const acquisitionFile = path.join(root, "acquisition.json");
  const inspect = () =>
    withReviewedPilot(
      {
        snapshot,
        manifestFile: privateOutput,
        manifestChecksum,
        acquisitionFile,
      },
      ({ scope }) => scope.acquisition_fingerprint,
    );
  await writeFile(
    acquisitionFile,
    JSON.stringify({ version: 1, fingerprint, files }),
  );
  assert.equal(await inspect(), fingerprint);
  files[0].sha256 = "0".repeat(64);
  const changed = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex");
  await writeFile(
    acquisitionFile,
    JSON.stringify({ version: 1, fingerprint: changed, files }),
  );
  await assert.rejects(
    inspect(),
    /closure disagrees with the verified acquisition/,
  );
});

test("pilot destinations preserve relation candidates and ignore linked-note tasks", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-pilot-destinations-boundary-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateOutput, manifestChecksum } = await preview(root);
  const result = await withReviewedPilot(
    {
      snapshot: fixture,
      manifestFile: privateOutput,
      manifestChecksum,
    },
    (input) => {
      const report = structuredClone(input.report);
      const alias = report.relationships.find(
        (entry) => entry.rawTarget === "Shared Alias",
      );
      alias.status = "ambiguous";
      alias.candidates = [
        "note:path:notes/unselected-one.md",
        "note:path:notes/unselected-two.md",
      ];
      report.records.push({
        kind: "task",
        key: "task:linked-note-must-not-import",
        sourcePath: "notes/Shared Source.md",
        checksum: report.records[0].checksum,
        destination: {
          type: "quest",
          parentKey: "note:path:notes/shared source.md",
          pilotKey: "bad",
        },
        task: { text: "Do not import this", line: 99 },
      });
      return materializePilotDestinations({ ...input, report });
    },
  );
  assert.equal(
    result.entries.filter((entry) => entry.entryKind === "quest").length,
    1,
  );
  const unresolved = result.entries.find(
    (entry) =>
      entry.entryKind === "link" &&
      entry.decision === "unresolved" &&
      entry.mapping.rawTarget === "Shared Alias",
  );
  assert.ok(unresolved);
  assert.equal(unresolved.mapping.targetItemId, null);
  assert.deepEqual(unresolved.mapping.candidateSourceKeys, [
    "note:path:notes/unselected-one.md",
    "note:path:notes/unselected-two.md",
  ]);
});

test("pilot destinations reject link metadata that does not match the reviewed source bytes", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-pilot-relation-proof-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateOutput, manifestChecksum } = await preview(root);
  await assert.rejects(
    withReviewedPilot(
      { snapshot: fixture, manifestFile: privateOutput, manifestChecksum },
      (input) => {
        const report = structuredClone(input.report);
        const link = report.relationships.find(
          (entry) => entry.relationType === "link",
        );
        link.sourceChecksum = "0".repeat(64);
        return materializePilotDestinations({ ...input, report });
      },
    ),
    /source-occurrence-does-not-match-reviewed-bytes/,
  );
});
