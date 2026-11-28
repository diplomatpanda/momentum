import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

import { classifyNote } from "../scripts/vault/hq-note-classification.mjs";
import {
  buildHqPreview,
  ownerDecisionMarkdown,
  portableHqPreview,
  reconcileHqPreview,
} from "../scripts/vault/hq-preview.mjs";

test("Note classification separates authored references from saved resources", () => {
  assert.deepEqual(
    classifyNote({
      relativePath: "notes/ordinary.md",
      body: "See [[another note]] and https://example.com for context.",
    }),
    ["note"],
  );
  assert.deepEqual(
    classifyNote({
      relativePath: "notes/tool.md",
      fields: { type: "tool" },
    }),
    ["resource", "tool"],
  );
  assert.deepEqual(
    classifyNote({
      relativePath: "notes/gallery.md",
      body: "![[image.png]]",
    }),
    ["gallery", "resource"],
  );
  assert.deepEqual(
    classifyNote({
      relativePath: "notes/saved.md",
      fields: { url: "https://example.com" },
    }),
    ["link", "resource"],
  );
});

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-hq-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "02 - Project List"), { recursive: true });
  await mkdir(path.join(root, "01 - Master Task List"), { recursive: true });
  await mkdir(path.join(root, "03 - Review List"), { recursive: true });
  await mkdir(path.join(root, "80 - Archives"), { recursive: true });
  await mkdir(path.join(root, "10 - Administrivia", "Credentials"), {
    recursive: true,
  });
  await writeFile(
    path.join(root, "02 - Project List", "02 - Project Store.md"),
    [
      "## Project Areas",
      "- [ ] [[Software]] #area/software",
      "## Projects",
      "- [ ] [[Momentum]] #project/momentum #area/software",
      "## Sub-Projects",
      "- [ ] [[Weekly]] #subproject/weekly #project/momentum",
      "## Tasks",
      "### Momentum",
      "- [ ] Add weekly review #project/momentum",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "01 - Master Task List", "01 - Master Task Store.md"),
    [
      "- [ ] Outcome project 🆔 outcome-project",
      "- [ ] Write release notes",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "01 - Master Task List", "01 - Inbox Store.md"),
    "- [x] Archived inbox item\n",
  );
  await writeFile(
    path.join(root, "03 - Review List", "03 - Review Store.md"),
    "- [ ] Check out [Tool](https://example.com/tool)\n",
  );
  await writeFile(
    path.join(root, "12 - Efforts.md"),
    "---\ntype: note\ntags: [software]\n---\nA current note.\n",
  );
  await writeFile(
    path.join(root, "80 - Archives", "old.md"),
    "An archived note.\n",
  );
  await writeFile(
    path.join(root, "10 - Administrivia", "Credentials", "Credentials.md"),
    "Preserved source fixture.\n",
  );
  return root;
}

test("builds a deterministic HQ proposal with hierarchy, tasks and note families", async (t) => {
  const root = await fixture(t);
  const first = await buildHqPreview(root);
  const second = await buildHqPreview(root);
  assert.equal(first.source.fingerprint, second.source.fingerprint);
  assert.equal(first.summary.areas, 1);
  assert.equal(first.summary.projects, 1);
  assert.equal(first.summary.subprojects, 1);
  assert.equal(first.summary.linkedTasks, 1);
  const topProject = first.projects.find((item) => item.kind === "project");
  const childProject = first.projects.find(
    (item) => item.kind === "subproject",
  );
  assert.equal(childProject.parentSourceKey, topProject.key);
  assert.equal(
    first.tasks.find((item) => item.section === "Tasks").projectSourceKey,
    topProject.key,
  );
  assert.equal(first.summary.masterTasks, 3);
  assert.equal(first.summary.reviewRows, 1);
  assert.equal(first.summary.archivedNotes, 1);
  assert.equal(first.notes.filter((item) => item.sensitiveReview).length, 1);
  assert.equal(
    first.notes.find((item) => item.sensitiveReview).disposition,
    "sensitive-review",
  );
  assert.ok(
    first.tasks.some(
      (item) =>
        item.title === "Outcome project" &&
        item.promotion === "review-promotion",
    ),
  );
  assert.ok(
    first.notes.some(
      (item) => item.archived && item.subtypes.includes("archived"),
    ),
  );
  assert.ok(first.notes.some((item) => item.subtypes.includes("note")));
  assert.equal(portableHqPreview(first).notes, undefined);
  const withEvidence = await buildHqPreview(root, {
    dryRun: {
      source: { fingerprint: "dry-fingerprint" },
      counts: {
        relationships: 2,
        attachments: 1,
        unresolved: 1,
        collisions: 0,
      },
      relationships: [{ sourceKey: "note:path:x" }],
      attachments: [],
    },
  });
  assert.equal(withEvidence.source.dryRunFingerprint, "dry-fingerprint");
  assert.equal(withEvidence.summary.dryRunRelationships, 2);
  assert.equal(withEvidence.dryRunEvidence.relationships.length, 1);
});

test("reconciliation reuses exact source matches and flags name-only candidates", async (t) => {
  const root = await fixture(t);
  const preview = await buildHqPreview(root);
  const note = preview.notes.find((item) => item.path === "12 - Efforts.md");
  const live = {
    entries: [
      {
        sourceKey: `note:path:${note.path.toLowerCase()}:original-note`,
        sourcePath: note.path,
        sourceChecksum: note.sha256,
        destinationKind: "note",
        destinationId: "note-1",
        observedVersion: 4,
        status: "committed",
      },
    ],
    notes: [{ id: "note-1", title: note.title, version: 4 }],
    projects: [],
    tasks: [],
  };
  const reconciled = reconcileHqPreview(preview, live);
  assert.equal(reconciled.reconciliation.matched, 1);
  assert.deepEqual(
    reconciled.notes.find((item) => item.path === note.path).reconciliation,
    {
      status: "reuse",
      destinationKind: "note",
      destinationId: "note-1",
      observedVersion: 4,
      sourceKey: `note:path:${note.path.toLowerCase()}:original-note`,
    },
  );
  const changed = reconcileHqPreview(preview, {
    ...live,
    entries: [],
    notes: [{ id: "other", title: note.title, version: 1 }],
  });
  assert.equal(
    changed.notes.find((item) => item.path === note.path).reconciliation.status,
    "review",
  );
  const decisions = ownerDecisionMarkdown(changed);
  assert.match(decisions, /Canonical Note matches requiring review/);
  assert.match(decisions, /possible destination IDs: `other`/);
  assert.match(
    decisions,
    /Ambiguous or unresolved authored links and attachment occurrences are reviewed separately/,
  );
});

test("CLI output is private-detail and portable summary is aggregate-only", async (t) => {
  const root = await fixture(t);
  const privateFile = path.join(root, "private.json");
  const portableFile = path.join(root, "portable.json");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  await promisify(execFile)(process.execPath, [
    path.resolve("scripts/vault/hq-preview.mjs"),
    "--vault",
    root,
    "--private-output",
    privateFile,
    "--portable-output",
    portableFile,
  ]);
  const privateReport = JSON.parse(await readFile(privateFile, "utf8"));
  const portableReport = JSON.parse(await readFile(portableFile, "utf8"));
  assert.equal(privateReport.format, "momentum-hq-migration-preview-v1");
  assert.equal(portableReport.source.fileCount, privateReport.source.fileCount);
  assert.equal(portableReport.notes, undefined);
  assert.equal(
    JSON.stringify(portableReport).includes("02 - Project Store.md"),
    false,
  );
});

test("task identities survive line moves and retain dates and dependencies", async (t) => {
  const root = await fixture(t);
  const first = await buildHqPreview(root);
  const firstTask = first.tasks.find(
    (item) => item.title === "Outcome project",
  );
  const masterPath = path.join(
    root,
    "01 - Master Task List",
    "01 - Master Task Store.md",
  );
  await writeFile(
    masterPath,
    "- [ ] Unrelated\n- [ ] Outcome project 🛫 2027-01-02 ➕ 2026-12-01 🆔 outcome-project ⛔ setup\n",
  );
  const second = await buildHqPreview(root);
  const moved = second.tasks.find((item) => item.title === "Outcome project");
  assert.equal(moved.key, firstTask.key);
  assert.equal(moved.targetStartDate, "2027-01-02");
  assert.equal(moved.createdDate, "2026-12-01");
  assert.equal(moved.blockedBy, "setup");
  assert.equal(moved.idMarker, "outcome-project");
});

test("source inventory includes binary files and reports exact baseline drift", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "asset.png"), Buffer.from([1, 2, 3]));
  const baseline = await mkdtemp(path.join(tmpdir(), "momentum-hq-baseline-"));
  t.after(() => rm(baseline, { recursive: true, force: true }));
  await cp(root, baseline, { recursive: true });
  await writeFile(path.join(root, "asset.png"), Buffer.from([1, 2, 4]));
  const preview = await buildHqPreview(root, { snapshotRoot: baseline });
  assert.ok(
    preview.sourceFiles.some(
      (file) => file.path === "asset.png" && file.extension === "png",
    ),
  );
  assert.equal(preview.source.snapshotDelta.addedCount, 0);
  assert.equal(preview.source.snapshotDelta.removedCount, 0);
  assert.equal(preview.source.snapshotDelta.changedCount, 1);
});

test("legacy index and dashboard pages are marked source-only", async (t) => {
  const root = await fixture(t);
  for (const relativePath of [
    "01 - Master Task List/01 - Master Task List.md",
    "02 - Project List/02 - Project List.md",
    "03 - Review List/03 - Review List.md",
    "11 - Dashboards/11 - Dashboards.md",
  ]) {
    const filename = path.join(root, relativePath);
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, "# Index\n");
  }
  const preview = await buildHqPreview(root);
  assert.deepEqual(
    preview.notes
      .filter((note) =>
        /^(?:01 - Master Task List\/01 - Master Task List|02 - Project List\/02 - Project List|03 - Review List\/03 - Review List|11 - Dashboards\/11 - Dashboards)\.md$/iu.test(
          note.path,
        ),
      )
      .map((note) => note.disposition),
    ["source-only", "source-only", "source-only", "source-only"],
  );
});
