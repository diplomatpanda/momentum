import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSyntheticMediaFixture, sha256 } from "../scripts/m20-export.mjs";
import { GALLERY_OCCURRENCE_MIGRATION } from "../scripts/m24-gallery-occurrence-storage.mjs";
import { makeMediaPortableProjection } from "../scripts/m24-media-portable-profile.mjs";
import { readSelectedMediaGallery } from "../scripts/m24-media-portable-read.mjs";
import { restoreMediaPortableToDisposable } from "../scripts/m24-media-portable-restore.mjs";
import { prepareVaultImportPlan } from "../scripts/vault/preflight.mjs";
import { GENERATED_AT } from "./m24-imported-media-fixture.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const selectedKey = "note:id:m24-gallery-proof";
const media = [
  [
    "gallery.jpg",
    "image/jpeg",
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x4d, 0x32, 0x34]),
  ],
  [
    "gallery.heic",
    "image/heic",
    Buffer.from("0000001866747970686569634d3234", "hex"),
  ],
  [
    "gallery.mp4",
    "video/mp4",
    Buffer.from("00000018667479706d7034324d3234", "hex"),
  ],
  [
    "gallery.pdf",
    "application/pdf",
    Buffer.from("%PDF-1.4\n% disposable fixture\n"),
  ],
];

async function inventory(snapshot, root, name, prior) {
  const privateOutput = join(root, `${name}.json`);
  const args = [
    join(repository, "scripts/vault/dry-run.mjs"),
    "--snapshot",
    snapshot,
    "--pilot",
    join(repository, "docs/vault-audit/pilot.json"),
    "--private-output",
    privateOutput,
    "--portable-output",
    join(root, `${name}-aggregate.json`),
  ];
  if (prior) args.push("--prior-manifest", prior);
  execFileSync(process.execPath, args, { cwd: repository, stdio: "pipe" });
  const manifestBytes = await readFile(privateOutput);
  const manifest = JSON.parse(manifestBytes);
  const plan = await prepareVaultImportPlan({
    snapshot,
    manifestBytes,
    manifestChecksum: sha256(manifestBytes),
    approvedSnapshot: manifest.source,
  });
  return { plan, privateOutput };
}

async function enableGalleryFixture(sql) {
  const applied =
    await sql`SELECT id FROM schema_migrations WHERE id=${GALLERY_OCCURRENCE_MIGRATION}`;
  if (applied.length) return;
  const file = new URL(
    `../migrations/held/${GALLERY_OCCURRENCE_MIGRATION}.sql`,
    import.meta.url,
  );
  const migration = await readFile(file, "utf8");
  await sql.begin(async (tx) => {
    await tx.unsafe(migration);
    await tx`INSERT INTO schema_migrations(id) VALUES (${GALLERY_OCCURRENCE_MIGRATION})`;
  });
}

function projectSelectedFixture(plan) {
  const selected = plan.files.find((file) =>
    file.records.some((record) => record.key === selectedKey),
  );
  assert.ok(selected);
  const fixture = createSyntheticMediaFixture();
  const note = fixture.contentItems[0];
  Object.assign(note, {
    kind: "Note",
    originalUrl: null,
    body: selected.rawMarkdown,
    originalBody: selected.rawMarkdown,
  });
  fixture.attachments = [];
  const galleryOccurrences = selected.attachmentRefs.map((ref) => {
    const id =
      ref.delivery.kind === "managed"
        ? `00000000-0000-4000-8000-${String(300 + ref.position).padStart(12, "0")}`
        : null;
    if (id) {
      const [, mediaType, bytes] = media.find(
        ([filename]) => ref.sourcePath === `attachments/${filename}`,
      );
      assert.equal(sha256(bytes), ref.sha256);
      assert.equal(bytes.byteLength, ref.size);
      fixture.attachments.push({
        id,
        bytes,
        path: `attachments/${ref.sha256}`,
        sha256: ref.sha256,
        size: ref.size,
        mediaType,
        sourceRefs: [
          { type: "content_item", id: note.id, field: "attachment" },
        ],
        sourceKey: `m26:attachment:${id}`,
        originalReference: ref.sourcePath,
        sourceMediaType: null,
        detectedMediaType: mediaType,
        checksumSha256: ref.sha256,
        byteSize: ref.size,
        position: ref.position,
        caption: ref.caption,
        version: 1,
      });
    }
    return {
      ownerKey: "local",
      occurrenceKey: sha256(`${ref.sourceKey}\0${ref.occurrenceLocator}`),
      contentItemId: note.id,
      sourceVersion: note.version,
      sourceChecksumSha256: ref.sourceChecksum,
      occurrenceLocator: ref.occurrenceLocator,
      sourcePosition: ref.position,
      rawReference: ref.rawReference,
      rawTarget: ref.rawTarget,
      rawFragment: ref.rawFragment || null,
      rawPipe: ref.rawPipe,
      caption: ref.caption,
      altText: ref.altText,
      confirmedWidth: ref.displayWidthPx,
      status: id
        ? "resolved"
        : ref.status === "ambiguous"
          ? "ambiguous"
          : "unresolved",
      attachmentId: id,
      createdAt: GENERATED_AT,
      updatedAt: GENERATED_AT,
    };
  });
  return {
    fixture,
    generatedAt: GENERATED_AT,
    sourceItemId: note.id,
    galleryOccurrences,
  };
}

test(
  "a synthetic note gallery imports from vetted occurrence evidence and restores in a clean database",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await mkdtemp(join(tmpdir(), "momentum-m24-import-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const snapshot = join(root, "vault");
    await cp(join(repository, "tests/fixtures/vault-inventory"), snapshot, {
      recursive: true,
    });
    for (const [name, , data] of media)
      await writeFile(join(snapshot, "attachments", name), data);
    await writeFile(
      join(snapshot, "Gallery.md"),
      [
        "---",
        "id: m24-gallery-proof",
        "---",
        '![Cover](attachments/gallery.jpg "An explicit caption")',
        "![[attachments/absent.png|unknown pipe text]]",
        "![[attachments/gallery.heic|160]]",
        "![[attachments/gallery.mp4]]",
        "![[attachments/gallery.pdf]]",
        "![[attachments/gallery.jpg]]",
        "",
      ].join("\n"),
    );
    const first = await inventory(snapshot, root, "first");
    const identical = await inventory(
      snapshot,
      root,
      "identical",
      first.privateOutput,
    );
    const source = projectSelectedFixture(first.plan);
    const projection = makeMediaPortableProjection(source);
    assert.deepEqual(
      makeMediaPortableProjection(projectSelectedFixture(identical.plan)),
      projection,
    );
    assert.equal(
      identical.plan.replacementProposals.unchanged.filter(
        (row) => row.sourceKey === selectedKey,
      ).length,
      6,
    );
    assert.equal(source.galleryOccurrences[1].status, "unresolved");
    assert.equal(source.galleryOccurrences[1].rawPipe, "unknown pipe text");
    assert.equal(source.galleryOccurrences[1].altText, null);
    assert.equal(source.galleryOccurrences[2].confirmedWidth, 160);
    assert.equal(source.galleryOccurrences[0].caption, "An explicit caption");

    const sourceAssets = join(root, "source-assets");
    const restoredAssets = join(root, "restored-assets");
    await mkdir(sourceAssets, { mode: 0o700 });
    await mkdir(restoredAssets, { mode: 0o700 });
    await withDisposableDatabase(
      "momentum_m20_m24_src",
      async ({ sql, restoreSandbox }) => {
        await enableGalleryFixture(sql);
        const importFixture = () =>
          restoreMediaPortableToDisposable({
            sandbox: restoreSandbox,
            projection,
            attachments: source.fixture.attachments,
            assetRoot: sourceAssets,
          });
        assert.equal((await importFixture()).mode, "restored");
        assert.equal((await importFixture()).mode, "replay");
        const exported = await readSelectedMediaGallery(
          sql,
          source.sourceItemId,
          { assetRoot: sourceAssets, generatedAt: GENERATED_AT },
        );
        assert.deepEqual(
          exported.manifest.galleryOccurrences,
          projection.manifest.galleryOccurrences,
        );
        assert.deepEqual(
          exported.manifest.attachments,
          projection.manifest.attachments,
        );
        await withDisposableDatabase(
          "momentum_m20_m24_dst",
          async (destination) => {
            await enableGalleryFixture(destination.sql);
            const restored = await restoreMediaPortableToDisposable({
              sandbox: destination.restoreSandbox,
              projection: exported,
              attachments: source.fixture.attachments,
              assetRoot: restoredAssets,
            });
            assert.equal(restored.restoredGalleryOccurrences, 6);
            assert.equal(restored.restoredMedia, 5);
            const [row] =
              await destination.sql`SELECT count(*)::integer AS count FROM content_asset_blobs`;
            assert.equal(row.count, 4);
          },
        );
      },
    );

    await writeFile(
      join(snapshot, "attachments/gallery.jpg"),
      Buffer.from([0xff, 0xd8, 0xff, 0x24]),
    );
    const changed = await inventory(
      snapshot,
      root,
      "changed",
      first.privateOutput,
    );
    const proposals = changed.plan.replacementProposals.replacements.filter(
      (row) => row.sourceKey === selectedKey,
    );
    assert.equal(proposals.length, 2);
    assert.ok(
      proposals.every(
        ({ previousSha256, sha256: candidate }) => previousSha256 !== candidate,
      ),
    );
  },
);
