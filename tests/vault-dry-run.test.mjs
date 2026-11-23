import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";

const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const pilot = path.join(repo, "docs", "vault-audit", "pilot.json");
const cli = path.join(repo, "scripts", "vault", "dry-run.mjs");

async function run(vault, root, suffix, prior = null, mapping = pilot) {
  const privateOutput = path.join(root, `private-${suffix}.json`);
  const portableOutput = path.join(root, `portable-${suffix}.json`);
  const args = [
    cli,
    "--snapshot",
    vault,
    "--pilot",
    mapping,
    "--private-output",
    privateOutput,
    "--portable-output",
    portableOutput,
  ];
  if (prior) args.push("--prior-manifest", prior);
  execFileSync(process.execPath, args, { cwd: repo, stdio: "pipe" });
  return {
    privateOutput,
    portableOutput,
    privateReport: JSON.parse(await readFile(privateOutput, "utf8")),
    portableReport: JSON.parse(await readFile(portableOutput, "utf8")),
  };
}

test("M26 pilot is byte-stable twice and keeps attachment evidence private", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-dry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await run(fixture, root, "first");
  const second = await run(fixture, root, "second");
  assert.deepEqual(
    await readFile(first.privateOutput),
    await readFile(second.privateOutput),
  );
  assert.deepEqual(
    await readFile(first.portableOutput),
    await readFile(second.portableOutput),
  );
  assert.equal(first.privateReport.statuses.ambiguous, 2);
  assert.equal(first.privateReport.statuses.hashedAttachments, 1);
  assert.equal(
    first.privateReport.attachments[0].sha256,
    "018bec67a07633bea3c096f12539d091e6f69a42e76341d9cec174e50fdbc74c",
  );
  assert.match(JSON.stringify(first.portableReport), /"counts"/);
  assert.doesNotMatch(
    JSON.stringify(first.portableReport),
    /Project Alpha|Shared Source|tiny\.png|momentum-m26/,
  );
});

test("the batch identity includes its selected mapping and guards prior reports", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-mapping-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mapping = JSON.parse(await readFile(pilot, "utf8"));
  mapping.projectSources.pop();
  const alternate = path.join(root, "mapping.json");
  await writeFile(alternate, JSON.stringify(mapping));
  const first = await run(fixture, root, "first");
  const second = await run(fixture, root, "second", null, alternate);
  assert.equal(
    first.privateReport.source.fingerprint,
    second.privateReport.source.fingerprint,
  );
  assert.notEqual(first.privateReport.batch.id, second.privateReport.batch.id);
  await assert.rejects(
    () => run(fixture, root, "unrelated", first.privateOutput, alternate),
    /invalid-prior-manifest/,
  );
});

test("explicit-ID links and inline media resolve while unreadable Markdown is accounted for", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-links-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(vault, "Named note.md"),
    "---\nid: Link-42\n---\nNote.\n",
  );
  await writeFile(
    path.join(vault, "References.md"),
    "[[Link-42]]\n\n![Sample](<attachments/tiny.png>)\n",
  );
  await writeFile(path.join(vault, "Unreadable.md"), Buffer.from([255, 200]));
  const { privateReport, portableReport } = await run(vault, root, "links");
  assert.ok(
    privateReport.relationships.some(
      ({ target, status, candidates }) =>
        target === "Link-42" &&
        status === "resolved" &&
        candidates[0] === "note:id:link-42",
    ),
  );
  assert.ok(
    privateReport.attachments.some(
      ({ sourceKey, sourcePath, status }) =>
        sourceKey === "note:path:references.md" &&
        sourcePath === "attachments/tiny.png" &&
        status === "hashed",
    ),
  );
  assert.ok(
    privateReport.unresolved.some(
      ({ sourcePath, reason, disposition }) =>
        sourcePath === "Unreadable.md" &&
        reason === "invalid-markdown-utf8" &&
        disposition === "original-preserved",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(portableReport),
    /Unreadable|References|Link-42/,
  );
});

test("relationships and attachments preserve each authored occurrence", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-occurrences-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const sourceText = [
    "---",
    "id: source-note",
    "---",
    "`[[Target#Repeat]]`",
    "```md",
    "[[Target#Repeat]]",
    "```",
    "😀 [[Target#Repeat]] and [[Target#Repeat]]",
    "[[Target#^block]]",
    "![[attachments/tiny.png]]",
    "![inline `caption`](<attachments/tiny.png>)",
    "",
  ].join("\r\n");
  const targetText = [
    "# Repeat",
    "# Repeat",
    "first ^block",
    "second ^block",
    "",
  ].join("\r\n");
  await writeFile(path.join(vault, "Source.md"), sourceText);
  await writeFile(path.join(vault, "Target.md"), targetText);

  const { privateReport, portableReport } = await run(
    vault,
    root,
    "occurrences",
  );
  const sourceKey = "note:id:source-note";
  const relationships = privateReport.relationships.filter(
    ({ sourceKey: key }) => key === sourceKey,
  );
  const sourceChecksum = privateReport.source.files.find(
    ({ path: sourcePath }) => sourcePath === "Source.md",
  ).sha256;

  assert.equal(relationships.length, 5);
  assert.deepEqual(
    relationships.map(({ occurrenceLocator, rawReference }) => [
      occurrenceLocator,
      rawReference,
    ]),
    [
      ["line:8:3", "[[Target#Repeat]]"],
      ["line:8:25", "[[Target#Repeat]]"],
      ["line:9:0", "[[Target#^block]]"],
      ["line:10:0", "![[attachments/tiny.png]]"],
      ["line:11:0", "![inline `caption`](<attachments/tiny.png>)"],
    ],
  );
  assert.ok(
    relationships.every(
      ({ sourceChecksum: checksum }) => checksum === sourceChecksum,
    ),
  );
  assert.ok(
    relationships
      .filter(({ relationType }) => relationType === "link")
      .every(
        ({ status, reason, anchorStatus }) =>
          status === "ambiguous" &&
          ["ambiguous-heading", "ambiguous-block"].includes(reason) &&
          anchorStatus === "ambiguous",
      ),
  );

  const attachments = privateReport.attachments.filter(
    ({ sourceKey: key }) => key === sourceKey,
  );
  assert.deepEqual(
    attachments.map(({ occurrenceLocator, rawReference }) => [
      occurrenceLocator,
      rawReference,
    ]),
    [
      ["line:10:0", "![[attachments/tiny.png]]"],
      ["line:11:0", "![inline `caption`](<attachments/tiny.png>)"],
    ],
  );
  assert.ok(
    attachments.every(
      ({ sourceChecksum: checksum, status }) =>
        checksum === sourceChecksum && status === "hashed",
    ),
  );
  assert.equal(relationships[4].rawLabel, "inline `caption`");
  assert.equal(attachments[1].rawLabel, "inline `caption`");
  assert.doesNotMatch(
    JSON.stringify(portableReport),
    /Source|Target|tiny\.png|rawReference/,
  );
});

test("quoted commas remain part of an alias instead of creating false targets", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-alias-comma-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(vault, "Contact.md"),
    `---\naliases: ["Doe, Jane", 'Lead, Engineer', Project Owner]\n---\nContact reference.\n`,
  );
  await writeFile(
    path.join(vault, "Alias references.md"),
    "[[Doe, Jane]] [[Lead, Engineer]] [[Project Owner]] [[Doe]]\n",
  );
  const { privateReport } = await run(vault, root, "quoted-aliases");
  const related = privateReport.relationships.filter(
    ({ sourceKey }) => sourceKey === "note:path:alias references.md",
  );
  assert.deepEqual(
    related.map(({ target, status, candidates }) => [
      target,
      status,
      candidates,
    ]),
    [
      ["Doe, Jane", "resolved", ["note:path:contact.md"]],
      ["Lead, Engineer", "resolved", ["note:path:contact.md"]],
      ["Project Owner", "resolved", ["note:path:contact.md"]],
      ["Doe", "unresolved", []],
    ],
  );
});

test("prior manifest proposes an unchanged explicit-ID rename", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-rename-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  await writeFile(
    path.join(vault, "stable.md"),
    "---\nid: Stable-Note\n---\nA stable note.\n",
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await run(vault, root, "first");
  await rename(path.join(vault, "stable.md"), path.join(vault, "renamed.md"));
  const second = await run(vault, root, "second", first.privateOutput);
  assert.equal(second.privateReport.renameCandidates.length, 1);
  assert.equal(second.privateReport.renameCandidates[0].status, "proposed");
  assert.equal(second.privateReport.renameCandidates[0].from, "stable.md");
  assert.equal(second.privateReport.renameCandidates[0].to, "renamed.md");
});

test("only unique unchanged bytes justify a path-keyed rename proposal", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-path-rename-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(vault, "old.md"), "Unique synthetic text.\n");
  await writeFile(path.join(vault, "copy-a.md"), "Shared synthetic text.\n");
  await writeFile(path.join(vault, "copy-b.md"), "Shared synthetic text.\n");
  const before = await run(vault, root, "before");
  await rename(path.join(vault, "old.md"), path.join(vault, "new.md"));
  await rename(path.join(vault, "copy-a.md"), path.join(vault, "copy-c.md"));
  const after = await run(vault, root, "after", before.privateOutput);
  assert.deepEqual(after.privateReport.renameCandidates, [
    {
      kind: "note",
      fromKey: "note:path:old.md",
      toKey: "note:path:new.md",
      from: "old.md",
      to: "new.md",
      evidence: "unique-unchanged-note-bytes",
      status: "proposed",
    },
  ]);
});

test("changed unkeyed tasks stay unresolved and duplicate explicit IDs collide", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-review-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  await writeFile(
    path.join(vault, "duplicate-a.md"),
    "---\nid: same-id\n---\nA\n",
  );
  await writeFile(
    path.join(vault, "duplicate-b.md"),
    "---\nid: SAME-ID\n---\nB\n",
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await run(vault, root, "first");
  const project = path.join(vault, "projects", "Project Alpha.md");
  const original = await readFile(project, "utf8");
  await writeFile(
    project,
    original.replace("Draft the first migration task", "Changed task text"),
  );
  const second = await run(vault, root, "second", first.privateOutput);
  assert.ok(
    second.privateReport.collisions.some(
      (item) => item.type === "note-id" && item.id === "same-id",
    ),
  );
  assert.ok(
    !second.privateReport.records.some(({ sourcePath }) =>
      ["duplicate-a.md", "duplicate-b.md"].includes(sourcePath),
    ),
  );
  assert.ok(
    second.privateReport.unresolved.some(
      (item) => item.reason === "changed-unkeyed-task",
    ),
  );
});

test("typed note and task IDs survive inert Markdown filtering", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-typed-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  await writeFile(
    path.join(vault, "typed.md"),
    "---\nid: Note-42\n---\n# Heading\n\n- [ ] Real task ^task-42\n\n<!--\n- [ ] Fake task ^fake\n[[Fake Link]]\n-->\n\nSee [[typed#^task-42]].\n",
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await run(vault, root, "typed");
  assert.ok(
    result.privateReport.records.some(
      (record) => record.key === "note:id:note-42",
    ),
  );
  assert.ok(
    result.privateReport.records.some(
      (record) =>
        record.identity?.type === "task-id" &&
        record.identity.value === "task-42" &&
        record.destination.parentKey === "note:id:note-42",
    ),
  );
  assert.ok(
    !result.privateReport.records.some(
      (record) => record.task?.text === "Fake task",
    ),
  );
  assert.ok(
    result.privateReport.relationships.some(
      (relationship) =>
        relationship.fragment === "^task-42" &&
        relationship.status === "resolved",
    ),
  );
});

test("task keys survive toggles and insertion while the pilot mapping stays scoped", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-task-identity-"),
  );
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(vault, "another.md"),
    "- [ ] Draft the first migration task\n",
  );
  const before = await run(vault, root, "before");
  const taskByPilot = ({ privateReport }) =>
    privateReport.records.find(
      (record) => record.destination.pilotKey === "alpha-task",
    );
  assert.equal(taskByPilot(before).sourcePath, "projects/Project Alpha.md");
  assert.ok(
    !before.privateReport.records.find(
      ({ sourcePath, kind }) => sourcePath === "another.md" && kind === "task",
    ).destination.pilotKey,
  );
  const alpha = path.join(vault, "projects", "Project Alpha.md");
  const text = await readFile(alpha, "utf8");
  await writeFile(
    alpha,
    text.replace(
      "- [ ] Draft the first migration task",
      "- [ ] Inserted earlier\n- [x] Draft the first migration task",
    ),
  );
  const after = await run(vault, root, "after", before.privateOutput);
  assert.equal(taskByPilot(after).key, taskByPilot(before).key);
  assert.equal(taskByPilot(after).task.toggle, "x");
  assert.ok(
    !after.privateReport.unresolved.some(
      ({ reason }) => reason === "changed-unkeyed-task",
    ),
  );
});

test("rejects output paths inside the snapshot", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-safety-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await import("node:child_process").then(({ spawnSync }) =>
    spawnSync(
      process.execPath,
      [
        cli,
        "--snapshot",
        fixture,
        "--pilot",
        pilot,
        "--private-output",
        path.join(fixture, "private.json"),
        "--portable-output",
        path.join(root, "portable.json"),
      ],
      { cwd: repo, encoding: "utf8" },
    ),
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /output-inside-snapshot/);
});
