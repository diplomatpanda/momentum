import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { buildVaultDryRun } from "../scripts/vault/dry-run.mjs";
import {
  CORE_FAMILY_FORMAT,
  CoreFamilyError,
  materializeCoreFamily,
  requireCoreFamily,
} from "../scripts/vault/core-family-plan.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const pilot = Buffer.from(JSON.stringify({ formatVersion: 1 }));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixtureManifest(snapshot) {
  const files = ["projects/Project Alpha.md", "notes/Shared Source.md"];
  const sources = await Promise.all(
    files.map(async (file) => {
      const bytes = await readFile(path.join(snapshot, file));
      return { path: file, size: bytes.length, sha256: sha256(bytes) };
    }),
  );
  const report = await buildVaultDryRun(snapshot, pilot);
  const project = report.records.find(
    (record) => record.sourcePath === files[0] && record.kind === "note",
  );
  const note = report.records.find(
    (record) => record.sourcePath === files[1] && record.kind === "note",
  );
  const task = report.records.find(
    (record) => record.sourcePath === files[0] && record.kind === "task",
  );
  const relation = report.relationships.find(
    (entry) =>
      entry.sourceKey === project.key &&
      entry.rawTarget === "../notes/Shared Source",
  );
  return {
    format: CORE_FAMILY_FORMAT,
    family: "core",
    acquisitionFingerprint: "a".repeat(64),
    sources,
    selection: {
      notes: [
        { sourceKey: project.key, sourcePath: files[0] },
        {
          sourceKey: note.key,
          sourcePath: files[1],
          reuse: { version: 3, fingerprint: "b".repeat(64) },
        },
      ],
      projects: [
        {
          sourceKey: project.key,
          sourcePath: files[0],
          state: "paused",
          lastDecision: "Keep the source note intact",
          nextAction: "Review the task",
        },
      ],
      quests: [
        {
          sourceKey: task.key,
          sourcePath: files[0],
          projectSourceKey: project.key,
          blockedReason: "waiting for review",
        },
      ],
      links: [
        {
          sourceKey: project.key,
          occurrenceLocator: relation.occurrenceLocator,
          targetKey: note.key,
        },
      ],
    },
  };
}

test("requireCoreFamily binds every source to one exact linked note", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-core-family-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(fixture, root, { recursive: true });
  const exact = path.join(root, "exact");
  await mkdir(path.join(exact, "projects"), { recursive: true });
  await mkdir(path.join(exact, "notes"), { recursive: true });
  await cp(
    path.join(root, "projects/Project Alpha.md"),
    path.join(exact, "projects/Project Alpha.md"),
  );
  await cp(
    path.join(root, "notes/Shared Source.md"),
    path.join(exact, "notes/Shared Source.md"),
  );
  const manifest = await fixtureManifest(exact);
  const required = requireCoreFamily(manifest);
  assert.equal(required.closure.length, 2);
  assert.ok(required.closure.every((entry) => entry.kind === "linked-note"));
  assert.deepEqual(
    required.closure.map((entry) => entry.relative),
    manifest.sources.map((entry) => entry.path),
  );
  assert.equal(required.selection.notes.length, manifest.sources.length);
});

test("materializeCoreFamily uses exact bytes, stable keys, reuse mapping, and conservative link resolution", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-core-family-materialize-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(fixture, root, { recursive: true });
  const exact = path.join(root, "exact");
  await mkdir(path.join(exact, "projects"), { recursive: true });
  await mkdir(path.join(exact, "notes"), { recursive: true });
  await cp(
    path.join(root, "projects/Project Alpha.md"),
    path.join(exact, "projects/Project Alpha.md"),
  );
  await cp(
    path.join(root, "notes/Shared Source.md"),
    path.join(exact, "notes/Shared Source.md"),
  );
  const manifest = await fixtureManifest(exact);
  const result = await materializeCoreFamily({
    manifest,
    snapshot: exact,
    scope: {
      batch_id: "11111111-1111-4111-8111-111111111111",
    },
  });
  assert.deepEqual(result.counts, {
    projects: 1,
    notes: 2,
    quests: 1,
    links: 1,
    attachments: 0,
  });
  assert.equal(
    result.entries.filter((entry) => entry.entryKind === "note").length,
    2,
  );
  const reused = result.entries.find((entry) =>
    entry.sourceKey.includes("notes/shared source"),
  );
  assert.deepEqual(reused.mapping.reuse, {
    version: 3,
    fingerprint: "b".repeat(64),
  });
  const link = result.entries.find((entry) => entry.entryKind === "link");
  assert.equal(link.decision, "link");
  assert.equal(
    link.mapping.targetSourceKey,
    manifest.selection.notes[1].sourceKey,
  );
  const borrowedSource = structuredClone(manifest);
  borrowedSource.selection.links[0].sourceKey =
    manifest.selection.notes[1].sourceKey;
  assert.throws(
    () => requireCoreFamily(borrowedSource),
    /borrowed-note-link-source/,
  );
  assert.deepEqual(
    result.entries.map((entry) => entry.sequence),
    [1, 2, 3, 4, 5],
  );
  const origin = result.entries.find(
    (entry) =>
      entry.entryKind === "note" &&
      entry.sourcePath === "projects/Project Alpha.md",
  );
  assert.equal(
    origin.sourceChecksum,
    sha256(await readFile(path.join(exact, origin.sourcePath))),
  );
});

test("core family rejects closure, identity, and unresolved task choices", () => {
  const base = {
    format: CORE_FAMILY_FORMAT,
    family: "core",
    acquisitionFingerprint: "a".repeat(64),
    sources: [{ path: "note.md", size: 1, sha256: "b".repeat(64) }],
    selection: {
      notes: [{ sourceKey: "note:path:note.md", sourcePath: "note.md" }],
      projects: [],
      quests: [],
      links: [],
    },
  };
  assert.throws(
    () =>
      requireCoreFamily({
        ...base,
        sources: [{ ...base.sources[0], path: "note.txt" }],
      }),
    (error) =>
      error instanceof CoreFamilyError && error.code === "source-not-markdown",
  );
  assert.throws(
    () =>
      requireCoreFamily({
        ...base,
        selection: {
          ...base.selection,
          projects: [{ sourceKey: "other", sourcePath: "note.md" }],
        },
      }),
    (error) =>
      error instanceof CoreFamilyError &&
      error.code === "project-note-identity-mismatch",
  );
  assert.throws(
    () =>
      requireCoreFamily({
        ...base,
        selection: { ...base.selection, notes: [] },
      }),
    (error) =>
      error instanceof CoreFamilyError &&
      error.code === "source-selection-incomplete",
  );
  const [note] = base.selection.notes;
  const selectedProject = { ...note, state: "active" };
  assert.throws(
    () =>
      requireCoreFamily({
        ...base,
        selection: {
          ...base.selection,
          projects: [{ ...selectedProject, state: "archived" }],
        },
      }),
    /invalid-project-state/,
  );
  assert.throws(
    () =>
      requireCoreFamily({
        ...base,
        selection: {
          ...base.selection,
          projects: [selectedProject],
          quests: [
            {
              sourceKey: "task:fixture",
              sourcePath: note.sourcePath,
              projectSourceKey: note.sourceKey,
              targetStartDate: "2026-02-30",
            },
          ],
        },
      }),
    /invalid-quest-targetStartDate/,
  );
});
