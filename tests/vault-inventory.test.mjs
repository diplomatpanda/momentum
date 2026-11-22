import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  cp,
  link,
  mkdtemp,
  readFile,
  writeFile,
  rm,
  symlink,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const fixture = path.join(here, "fixtures", "vault-inventory");
const cli = path.join(repo, "scripts", "vault", "inventory.mjs");
assert.ok(existsSync(cli), `inventory CLI is not present at ${cli}`);

function tempName(prefix) {
  return mkdtemp(path.join(tmpdir(), `momentum-vault-inventory-${prefix}`));
}

async function makeSnapshot(prefix = "snapshot") {
  const root = await tempName(prefix);
  const snapshot = path.join(root, "snapshot");
  await cp(fixture, snapshot, { recursive: true });
  // Keep the tracked fixture readable while exercising fatal UTF-8 handling.
  await writeFile(
    path.join(snapshot, "malformed.md"),
    Buffer.from([0x66, 0x80, 0x67]),
  );
  return { root, snapshot };
}

function runInventory(snapshot, privateOutput, portableOutput, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [
      cli,
      "--snapshot",
      snapshot,
      "--private-output",
      privateOutput,
      "--portable-output",
      portableOutput,
      ...extraArgs,
    ],
    {
      cwd: repo,
      encoding: "utf8",
      env: process.env,
    },
  );
}

async function reportAt(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

function stablePortable(report) {
  return JSON.stringify(report, null, 2);
}

function reportText(report) {
  return JSON.stringify(report);
}

test("synthetic vault inventory has the expected aggregate families and examples", async (t) => {
  const { root, snapshot } = await makeSnapshot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  const result = runInventory(snapshot, privateOutput, portableOutput);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const privateReport = await reportAt(privateOutput);
  const portableReport = await reportAt(portableOutput);

  // The fixture contains eleven Markdown paths (one malformed), one JS file, one
  // PNG and one text file. Three dot-directory files are excluded.
  assert.equal(privateReport.coverage.files.visible, 14);
  assert.equal(privateReport.coverage.files.total, 17);
  assert.equal(privateReport.counts.files, 14);
  assert.equal(privateReport.counts.markdownFiles, 11);
  assert.equal(privateReport.featureCounts.tasks, 2);
  assert.equal(privateReport.featureCounts.wikilinks, 4);
  assert.equal(privateReport.featureCounts.embeds, 1);
  assert.equal(privateReport.coverage.code.files, 1);
  assert.equal(privateReport.featureCounts.query, 1);
  assert.equal(privateReport.featureCounts["attention-source-query"], 1);
  assert.equal(privateReport.counts.invalidUtf8, 1);
  assert.deepEqual(
    privateReport.resolution.aliases.filter(
      (alias) => alias.status === "ambiguous",
    ),
    [
      {
        alias: "shared alias",
        targets: ["notes/Alias One.md", "notes/Alias Two.md"],
        status: "ambiguous",
      },
    ],
  );
  assert.equal(privateReport.resolution.aliasStats.ambiguous, 1);
  assert.equal(privateReport.resolution.linkStats.ambiguous, 2);
  assert.equal(privateReport.resolution.linkStats.resolved, 5);
  const relativeLinks = privateReport.resolution.links.filter((link) =>
    link.target.includes("nested/Shared Source"),
  );
  assert.equal(relativeLinks.length, 2);
  for (const relativeLink of relativeLinks) {
    assert.deepEqual(relativeLink.candidates, [
      "notes/nested/Shared Source.md",
    ]);
    assert.equal(relativeLink.status, "resolved");
  }
  assert.deepEqual(privateReport.fileTypes, { txt: 1, png: 1, md: 11, js: 1 });
  const byPath = Object.fromEntries(
    privateReport.manifest.map((file) => [file.path, file]),
  );
  assert.deepEqual(byPath["projects/Project Alpha.md"].features, [
    "aliases",
    "frontmatter",
    "pending",
    "project",
    "status",
    "tag",
    "tasks",
    "uncompleted",
    "wikilinks",
  ]);
  assert.deepEqual(byPath["projects/Project Beta.md"].features, [
    "aliases",
    "frontmatter",
    "pending",
    "project",
    "status",
    "tasks",
    "uncompleted",
    "wikilinks",
  ]);
  assert.deepEqual(byPath["notes/Shared Source.md"].features, [
    "aliases",
    "frontmatter",
    "tag",
    "wikilinks",
  ]);
  assert.deepEqual(byPath["notes/Embed Note.md"].features, [
    "embeds",
    "frontmatter",
    "wikilinks",
  ]);
  assert.deepEqual(byPath["notes/Code Sample.md"].features, ["frontmatter"]);
  assert.deepEqual(byPath["notes/Dashboard.md"].features, [
    "attention-source-query",
    "blocked",
    "dataview",
    "frontmatter",
    "plugin",
    "query",
    "status",
    "tasks-query",
    "time",
    "type-query",
    "uncompleted",
  ]);
  assert.equal(
    privateReport.counts.unreadable,
    0,
    "malformed UTF-8 is readable but not analyzable",
  );

  const portableText = stablePortable(portableReport);
  assert.ok(
    !portableText.includes(
      "This is a synthetic source reused by two projects.",
    ),
  );
  assert.ok(!portableText.includes("Draft the first migration task"));
  assert.ok(
    !portableText.includes(snapshot),
    "portable output must not disclose the snapshot path",
  );
  assert.ok(
    !portableText.includes("Project Alpha.md"),
    "portable output must not disclose source filenames",
  );
  assert.equal(
    portableReport.sourceFingerprint,
    undefined,
    "portable output must not expose a source fingerprint",
  );
  assert.equal(
    privateReport.manifestFingerprint,
    undefined,
    "private output keeps only sourceFingerprint",
  );
  assert.equal(
    privateReport.snapshot.path,
    snapshot,
    "private output records the selected snapshot provenance",
  );
});

test("identical snapshots reproduce the portable report and content changes alter its fingerprint", async (t) => {
  const first = await makeSnapshot("snapshot-a-");
  const second = await makeSnapshot("snapshot-b-");
  t.after(async () =>
    Promise.all([
      rm(first.root, { recursive: true, force: true }),
      rm(second.root, { recursive: true, force: true }),
    ]),
  );
  const firstPrivate = path.join(first.root, "private.json");
  const firstPortable = path.join(first.root, "portable.json");
  const secondPrivate = path.join(second.root, "private.json");
  const secondPortable = path.join(second.root, "portable.json");
  assert.equal(
    runInventory(first.snapshot, firstPrivate, firstPortable).status,
    0,
  );
  assert.equal(
    runInventory(second.snapshot, secondPrivate, secondPortable).status,
    0,
  );
  const firstReport = await reportAt(firstPrivate);
  const secondReport = await reportAt(secondPrivate);
  assert.equal(
    stablePortable(await reportAt(firstPortable)),
    stablePortable(await reportAt(secondPortable)),
  );
  const firstFingerprint = firstReport.sourceFingerprint;
  const secondFingerprint = secondReport.sourceFingerprint;
  assert.ok(firstFingerprint, "private report includes a manifest fingerprint");
  assert.equal(
    firstFingerprint,
    secondFingerprint,
    "same relative files and bytes have the same fingerprint",
  );

  await writeFile(
    path.join(second.snapshot, "notes", "Shared Source.md"),
    "changed synthetic source\n",
  );
  const changedPrivate = path.join(second.root, "changed-private.json");
  const changedPortable = path.join(second.root, "changed-portable.json");
  assert.equal(
    runInventory(second.snapshot, changedPrivate, changedPortable).status,
    0,
  );
  const changed = await reportAt(changedPrivate);
  const changedFingerprint = changed.sourceFingerprint;
  assert.notEqual(
    changedFingerprint,
    firstFingerprint,
    "content changes alter the manifest fingerprint",
  );
});

test("records an unreadable file when the host permits a permission-injected case", async (t) => {
  if (process.platform === "win32") {
    t.skip(
      "Windows ACLs require an explicit account-level fixture and are not mutated by this test",
    );
    return;
  }
  const { root, snapshot } = await makeSnapshot("unreadable-");
  const target = path.join(snapshot, "notes", "Shared Source.md");
  t.after(async () => {
    await chmod(target, 0o644).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await chmod(target, 0);
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  const result = runInventory(snapshot, privateOutput, portableOutput);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = await reportAt(privateOutput);
  if (report.counts.unreadable === 0) {
    t.skip("host process can still read chmod(0) files");
    return;
  }
  assert.equal(report.counts.unreadable, 1);
  assert.equal(
    report.manifest.find((file) => file.path === "notes/Shared Source.md")
      .status,
    "unreadable",
  );
});

test("rejects output paths inside the selected snapshot", async (t) => {
  const { root, snapshot } = await makeSnapshot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = runInventory(
    snapshot,
    path.join(snapshot, "private-output.json"),
    path.join(snapshot, "portable-output.json"),
  );
  assert.notEqual(
    result.status,
    0,
    "writing reports into the source snapshot is unsafe",
  );
  assert.ok(!existsSync(path.join(snapshot, "private-output.json")));
  assert.ok(!existsSync(path.join(snapshot, "portable-output.json")));
});

test("skips symlinked source paths and records the exclusion", async (t) => {
  const { root, snapshot } = await makeSnapshot();
  const outsideDirectory = path.join(root, "outside-vault");
  const outside = path.join(outsideDirectory, "outside-secret.md");
  await cp(path.join(snapshot, "notes"), outsideDirectory, { recursive: true });
  await writeFile(outside, "outside-marker-must-not-be-read\n");
  const linkPath = path.join(snapshot, "linked-notes");
  try {
    await symlink(
      outsideDirectory,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    t.skip(
      `symlink creation unavailable on this platform: ${error.code ?? error.message}`,
    );
    return;
  }
  t.after(() => rm(root, { recursive: true, force: true }));
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  const result = runInventory(snapshot, privateOutput, portableOutput);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(!result.stdout.includes("outside-marker-must-not-be-read"));
  assert.ok(!result.stderr.includes("outside-marker-must-not-be-read"));
  const privateReport = await reportAt(privateOutput);
  const portableReport = await reportAt(portableOutput);
  assert.equal(privateReport.exclusions.counts.symlink.symlinks, 1);
  assert.ok(
    privateReport.exclusions.entries.some(
      (entry) => entry.path === "linked-notes" && entry.reason === "symlink",
    ),
  );
  assert.ok(
    !reportText(privateReport).includes("outside-marker-must-not-be-read"),
  );
  assert.ok(
    !reportText(portableReport).includes("outside-marker-must-not-be-read"),
  );
});

test("rejects a hardlinked output target without overwriting it", async (t) => {
  const { root, snapshot } = await makeSnapshot("hardlink-");
  t.after(() => rm(root, { recursive: true, force: true }));
  const preserved = path.join(root, "preserved.json");
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  await writeFile(preserved, "preserve-this-output\n");
  await link(preserved, privateOutput);
  const result = runInventory(snapshot, privateOutput, portableOutput);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hardlink|output/i);
  assert.equal(await readFile(privateOutput, "utf8"), "preserve-this-output\n");
  assert.ok(!existsSync(portableOutput));
});

test("keeps note text and paths out of portable output and diagnostics", async (t) => {
  const { root, snapshot } = await makeSnapshot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  const result = runInventory(snapshot, privateOutput, portableOutput, [
    "--unexpected-option",
  ]);
  assert.notEqual(result.status, 0);
  const diagnostics = `${result.stdout}\n${result.stderr}`;
  assert.ok(
    !diagnostics.includes("This is a synthetic source reused by two projects."),
  );
  assert.ok(!diagnostics.includes(snapshot));
  assert.ok(!diagnostics.includes("outside-marker-must-not-be-read"));
});
