import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import postgres from "postgres";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  applyNativeSourceMigration,
  buildNativeSourceMigrationPlan,
  checkNativeSourceMigration,
  deriveReviewedReferencedPaths,
  persistNativeAttachments,
  persistNativeSourceProvenance,
  validateNativeSourceDatabase,
} from "../scripts/vault/native-source-migration.mjs";

const digest = (value) =>
  createHash("sha256").update(Buffer.from(value)).digest("hex");

async function tryLink(target, link, type) {
  try {
    await symlink(target, link, type);
    return true;
  } catch (error) {
    if (["EACCES", "EPERM", "UNKNOWN"].includes(error?.code)) return false;
    throw error;
  }
}

test("native source migration is deterministic and keeps unreferenced files recovery-only", async () => {
  const root = await mkdir(
    path.join(tmpdir(), `momentum-native-${Date.now()}`),
    {
      recursive: true,
    },
  );
  const snapshot = root;
  const output = path.join(root, "published");
  try {
    await mkdir(path.join(snapshot, "notes"), { recursive: true });
    await mkdir(path.join(snapshot, "attachments"), { recursive: true });
    await writeFile(path.join(snapshot, "notes", "source.md"), "# source\n");
    await writeFile(
      path.join(snapshot, "attachments", "image.bin"),
      Buffer.from([1, 2, 3]),
    );
    const files = [
      {
        path: "notes/source.md",
        sha256: digest("# source\n"),
        contentItemId: "00000000-0000-4000-8000-000000000001",
        evidenceKind: "source",
      },
      { path: "attachments/image.bin", sha256: digest(Buffer.from([1, 2, 3])) },
    ];
    const first = await buildNativeSourceMigrationPlan({
      snapshot,
      files,
      referencedPaths: ["notes/source.md"],
    });
    const second = await buildNativeSourceMigrationPlan({
      snapshot,
      files,
      referencedPaths: ["notes/source.md"],
    });
    assert.equal(first.planChecksum, second.planChecksum);
    assert.deepEqual(
      first.referenced.map((entry) => entry.path),
      ["notes/source.md"],
    );
    assert.deepEqual(
      first.recovery.map((entry) => entry.path),
      ["attachments/image.bin"],
    );
    const applied = await applyNativeSourceMigration(first, {
      snapshot,
      output,
    });
    assert.equal(applied.applied, true);
    assert.deepEqual(
      (await checkNativeSourceMigration(first, output)).ok,
      true,
    );
    const replay = await applyNativeSourceMigration(first, {
      snapshot,
      output,
    });
    assert.equal(replay.applied, false);
    assert.equal(
      await readFile(path.join(output, "native", "notes", "source.md"), "utf8"),
      "# source\n",
    );
    assert.deepEqual(await readdir(path.join(output, "native")), ["notes"]);
    assert.equal(
      (
        await readFile(
          path.join(output, "recovery", "attachments", "image.bin"),
        )
      ).toString("hex"),
      "010203",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native source migration rejects changed source bytes and unsafe paths", async () => {
  const root = await mkdir(
    path.join(tmpdir(), `momentum-native-invalid-${Date.now()}`),
    {
      recursive: true,
    },
  );
  try {
    await writeFile(path.join(root, "source.md"), "stable");
    await assert.rejects(
      buildNativeSourceMigrationPlan({
        snapshot: root,
        files: [
          {
            path: "source.md",
            sha256: digest("changed"),
            contentItemId: "00000000-0000-4000-8000-000000000001",
          },
        ],
        referencedPaths: ["source.md"],
      }),
      /Checksum mismatch/,
    );
    await assert.rejects(
      buildNativeSourceMigrationPlan({
        snapshot: root,
        files: [{ path: "../source.md", sha256: digest("stable") }],
      }),
      /Unsafe source path/,
    );
    await assert.rejects(
      buildNativeSourceMigrationPlan({
        snapshot: root,
        files: [{ path: "C:\\source.md", sha256: digest("stable") }],
      }),
      /Absolute source path/,
    );
    await assert.rejects(
      buildNativeSourceMigrationPlan({
        snapshot: root,
        files: [{ path: "source.md", sha256: digest("stable") }],
        referencedPaths: ["missing.md"],
      }),
      /missing from the index/,
    );
    await assert.rejects(
      buildNativeSourceMigrationPlan({
        snapshot: root,
        files: [
          {
            path: "source.md",
            sha256: digest("stable"),
            contentItemId: "not-a-uuid",
          },
        ],
        referencedPaths: ["source.md"],
      }),
      /valid native content item ID/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native source migration rejects symlinks, junctions, and unsafe destinations", async (t) => {
  const root = await mkdir(
    path.join(tmpdir(), `momentum-native-links-${Date.now()}`),
    { recursive: true },
  );
  const outside = await mkdir(
    path.join(root, "..", `momentum-native-outside-${Date.now()}`),
    {
      recursive: true,
    },
  );
  try {
    await writeFile(path.join(outside, "secret.md"), "outside-private");
    const fileLink = path.join(root, "linked.md");
    const fileLinked = await tryLink(
      path.join(outside, "secret.md"),
      fileLink,
      "file",
    );
    const junction = path.join(root, "linked-dir");
    const junctionCreated = await tryLink(outside, junction, "junction");
    if (!fileLinked && !junctionCreated) {
      t.skip("This Windows host does not permit symlink or junction fixtures.");
      return;
    }
    if (fileLinked)
      await assert.rejects(
        buildNativeSourceMigrationPlan({
          snapshot: root,
          files: [{ path: "linked.md", sha256: digest("outside-private") }],
        }),
        /link|reparse/i,
      );
    if (junctionCreated) {
      await assert.rejects(
        buildNativeSourceMigrationPlan({
          snapshot: root,
          files: [
            {
              path: "linked-dir/secret.md",
              sha256: digest("outside-private"),
            },
          ],
        }),
        /link|reparse/i,
      );
    }

    await writeFile(path.join(root, "safe.md"), "safe");
    const plan = await buildNativeSourceMigrationPlan({
      snapshot: root,
      files: [
        {
          path: "safe.md",
          sha256: digest("safe"),
          contentItemId: "00000000-0000-4000-8000-000000000001",
        },
      ],
      referencedPaths: ["safe.md"],
    });
    const externalOutput = await mkdir(
      path.join(root, "..", `momentum-native-output-${Date.now()}`),
      { recursive: true },
    );
    const outputLink = path.join(root, "output-link");
    const outputLinked = await tryLink(externalOutput, outputLink, "junction");
    if (outputLinked)
      await assert.rejects(
        applyNativeSourceMigration(plan, {
          snapshot: root,
          output: outputLink,
        }),
        /Output is a link/i,
      );
    await rm(externalOutput, { recursive: true, force: true });
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("native source migration rechecks replay bytes and publishes one race-safe result", async () => {
  const root = await mkdir(
    path.join(tmpdir(), `momentum-native-replay-${Date.now()}`),
    { recursive: true },
  );
  try {
    const source = path.join(root, "source.md");
    const output = path.join(root, "published");
    await writeFile(source, "stable");
    const plan = await buildNativeSourceMigrationPlan({
      snapshot: root,
      files: [
        {
          path: "source.md",
          sha256: digest("stable"),
          contentItemId: "00000000-0000-4000-8000-000000000001",
        },
      ],
      referencedPaths: ["source.md"],
    });
    const results = await Promise.all([
      applyNativeSourceMigration(plan, { snapshot: root, output }),
      applyNativeSourceMigration(plan, { snapshot: root, output }),
    ]);
    assert.deepEqual(results.map((result) => result.applied).sort(), [
      false,
      true,
    ]);
    await writeFile(source, "changed");
    await assert.rejects(
      applyNativeSourceMigration(plan, { snapshot: root, output }),
      /Checksum mismatch/,
    );
    await writeFile(source, "stable");
    await writeFile(path.join(output, "native", "source.md"), "tampered");
    await assert.rejects(
      applyNativeSourceMigration(plan, { snapshot: root, output }),
      /Destination checksum|does not match/,
    );
    assert.equal(
      await readFile(path.join(output, "native", "source.md"), "utf8"),
      "tampered",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native source migration keeps duplicate reviewed occurrences and rejects unavailable destinations", async () => {
  const root = await mkdir(
    path.join(tmpdir(), `momentum-native-occurrences-${Date.now()}`),
    { recursive: true },
  );
  try {
    await writeFile(path.join(root, "shared.md"), "shared");
    const plan = await buildNativeSourceMigrationPlan({
      snapshot: root,
      files: [{ path: "shared.md", sha256: digest("shared") }],
      referencedPaths: [
        {
          path: "shared.md",
          contentItemId: "00000000-0000-4000-8000-000000000001",
          occurrenceLocator: "review-a",
        },
        {
          path: "shared.md",
          contentItemId: "00000000-0000-4000-8000-000000000002",
          occurrenceLocator: "review-b",
        },
      ],
    });
    assert.equal(plan.referenced.length, 1);
    assert.deepEqual(
      plan.referenced[0].references.map((entry) => entry.occurrenceLocator),
      ["review-a", "review-b"],
    );

    const notDirectory = path.join(root, "not-a-directory");
    await writeFile(notDirectory, "file");
    await assert.rejects(
      applyNativeSourceMigration(plan, {
        snapshot: root,
        output: path.join(notDirectory, "published"),
      }),
      /not a directory/i,
    );

    const calls = [];
    const rows = [
      {
        path: "shared.md",
        sha256: digest("shared"),
        content_item_id: "00000000-0000-4000-8000-000000000001",
        occurrence_locator: "review-a",
        evidence_kind: "source",
        original_reference: null,
        source_key: "review-source",
      },
      {
        path: "shared.md",
        sha256: digest("shared"),
        content_item_id: "00000000-0000-4000-8000-000000000002",
        occurrence_locator: "review-b",
        evidence_kind: "source",
        original_reference: null,
        source_key: "review-source",
      },
    ];
    const references = await deriveReviewedReferencedPaths((strings) => {
      calls.push(strings.join(" "));
      if (strings.join(" ").includes("canonical_source_item_id IS NULL"))
        return [];
      return rows;
    });
    assert.match(calls[0], /canonical_source_item_id/);
    assert.deepEqual(
      references.map((entry) => entry.contentItemId),
      [
        "00000000-0000-4000-8000-000000000001",
        "00000000-0000-4000-8000-000000000002",
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  "pre-0060 reviewed sources without a canonical native item fail before publication",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 60_000 },
  async () => {
    const sql = postgres(process.env.TEST_DATABASE_URL, {
      max: 1,
      prepare: false,
    });
    const root = await mkdir(
      path.join(tmpdir(), `momentum-native-unlinked-${Date.now()}`),
      { recursive: true },
    );
    const contentItemId = randomUUID();
    const reviewItemId = randomUUID();
    const sourceRowId = randomUUID();
    const sourceId = `pre-0060:${sourceRowId}`;
    const sourcePath = `review/${sourceRowId}.md`;
    const sourceChecksum = digest("legacy review source");
    try {
      await sql`
        INSERT INTO content_items
          (id, owner_key, request_id, kind, title, body, status,
           captured_at, created_at, updated_at, version)
        VALUES
          (${contentItemId}, 'local', ${randomUUID()}, 'Review',
           'Legacy reviewed source', 'legacy review source', 'active',
           now(), now(), now(), 1)
      `;
      await sql`
        INSERT INTO movement_review_sources
          (id, owner_key, source_id, source_checksum, source_version,
           source_path, source_name)
        VALUES
          (${sourceRowId}, 'local', ${sourceId}, ${sourceChecksum}, 1,
           ${sourcePath}, 'legacy-review.md')
      `;
      await sql`
        INSERT INTO movement_review_items
          (id, owner_key, content_item_id, canonical_source_item_id,
           source_id, source_checksum, source_version, occurrence_key,
           position, raw_text)
        VALUES
          (${reviewItemId}, 'local', ${contentItemId}, NULL, ${sourceId},
           ${sourceChecksum}, 1, 'line-1', 1, 'legacy review source')
      `;
      await assert.rejects(
        deriveReviewedReferencedPaths(sql),
        /no native canonical content item; refusing recovery-only classification/,
      );
      await assert.rejects(
        readFile(path.join(root, "manifest.json")),
        (error) => error?.code === "ENOENT",
      );
    } finally {
      await sql`DELETE FROM movement_review_items WHERE id=${reviewItemId}`;
      await sql`DELETE FROM movement_review_sources WHERE id=${sourceRowId}`;
      await sql`DELETE FROM content_items WHERE id=${contentItemId}`;
      await sql.end({ timeout: 5 });
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("native attachment migration proves database provenance and byte reads", async (t) => {
  if (!process.env.TEST_DATABASE_URL) {
    t.skip("TEST_DATABASE_URL is required for PostgreSQL migration proof");
    return;
  }
  const sql = postgres(process.env.TEST_DATABASE_URL, {
    max: 1,
    prepare: false,
  });
  const root = await mkdir(
    path.join(tmpdir(), `momentum-native-db-${Date.now()}`),
    { recursive: true },
  );
  const itemId = randomUUID();
  const now = new Date().toISOString();
  try {
    await sql`INSERT INTO content_items
      (id, owner_key, request_id, kind, title, body, status, captured_at, created_at, updated_at, version)
      VALUES (${itemId}, 'local', ${randomUUID()}, 'Note', 'Native source', 'Attachment', 'active', ${now}, ${now}, ${now}, 1)`;
    const snapshot = path.join(root, "snapshot");
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]);
    await mkdir(path.join(snapshot, "attachments"), { recursive: true });
    await writeFile(path.join(snapshot, "attachments", "image.png"), bytes);
    const plan = await buildNativeSourceMigrationPlan({
      snapshot,
      files: [
        {
          path: "attachments/image.png",
          sha256: digest(bytes),
          contentItemId: itemId,
          originalReference: "attachments/image.png",
          evidenceKind: "attachment",
        },
      ],
      referencedPaths: [
        {
          path: "attachments/image.png",
          contentItemId: itemId,
          originalReference: "attachments/image.png",
          evidenceKind: "attachment",
        },
      ],
    });
    await sql`INSERT INTO movement_review_sources
      (id, owner_key, source_id, source_checksum, source_version, source_path, source_name, native_source_item_id)
      VALUES (${randomUUID()}, 'local', ${randomUUID()}, ${digest(bytes)}, 1, 'attachments/image.png', 'image.png', ${itemId})`;
    const derived = await deriveReviewedReferencedPaths(sql);
    assert.equal(
      derived.some(
        (entry) =>
          entry.path === "attachments/image.png" &&
          entry.contentItemId === itemId,
      ),
      true,
    );
    const assetRoot = path.join(root, "assets");
    assert.deepEqual(await persistNativeSourceProvenance(sql, plan), {
      inserted: 1,
    });
    assert.deepEqual(
      await persistNativeAttachments(sql, plan, { snapshot, assetRoot }),
      { inserted: 1 },
    );
    const [provenance] =
      await sql`SELECT content_item_id, source_path, source_checksum, evidence_kind FROM native_source_provenance WHERE content_item_id=${itemId}`;
    assert.equal(String(provenance.content_item_id), itemId);
    assert.equal(provenance.source_path, "attachments/image.png");
    assert.equal(provenance.source_checksum, digest(bytes));
    const [attachment] =
      await sql`SELECT checksum_sha256, byte_size FROM content_item_attachments WHERE content_item_id=${itemId}`;
    assert.equal(attachment.checksum_sha256, digest(bytes));
    assert.equal(Number(attachment.byte_size), bytes.byteLength);
    assert.deepEqual(
      await readFile(
        path.join(assetRoot, digest(bytes).slice(0, 2), digest(bytes)),
      ),
      bytes,
    );
    assert.deepEqual(
      await persistNativeAttachments(sql, plan, { snapshot, assetRoot }),
      { inserted: 0 },
    );
    assert.deepEqual(await validateNativeSourceDatabase(sql, plan), {
      ok: true,
      provenance: 1,
      attachments: 1,
    });
  } catch (error) {
    if (["ECONNREFUSED", "ENOTFOUND"].includes(error?.code))
      t.skip("Disposable PostgreSQL is unavailable");
    else throw error;
  } finally {
    await sql`DELETE FROM native_source_provenance WHERE content_item_id=${itemId}`.catch(
      () => undefined,
    );
    await sql`DELETE FROM content_item_attachments WHERE content_item_id=${itemId}`.catch(
      () => undefined,
    );
    await sql`DELETE FROM movement_review_sources WHERE native_source_item_id=${itemId}`.catch(
      () => undefined,
    );
    await sql`DELETE FROM content_items WHERE id=${itemId}`.catch(
      () => undefined,
    );
    await sql.end({ timeout: 5 });
    await rm(root, { recursive: true, force: true });
  }
});
