import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { publishVaultArchive } from "../scripts/vault/archive-store.mjs";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const localOrigin = "http://localhost";

test("the vault API filters real originals, previews inert text, and downloads exact Unicode-named files", async () => {
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    fsCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  const [list, detail, download] = await Promise.all([
    jiti.import("../app/api/library/vault/route.ts"),
    jiti.import("../app/api/library/vault/[id]/route.ts"),
    jiti.import("../app/api/library/vault/[id]/download/route.ts"),
  ]);
  const root = await mkdtemp(join(tmpdir(), "momentum-vault-api-"));
  const oldAssetRoot = process.env.MOMENTUM_ASSET_ROOT;
  process.env.MOMENTUM_ASSET_ROOT = root;
  const snapshot = join(root, "fixture");
  const archive = join(root, "vault-source-copy");
  const notePath = "notes/研究.md";
  const filePath = "files/圖檔.bin";
  const note = Buffer.from(
    "<script>window.fixture = true;</script>\n![](https://example.invalid/x)\n" +
      "body ".repeat(14_000),
  );
  const binary = Buffer.from([0, 17, 190, 255, 64]);
  const libraryId = "11111111-1111-4111-8111-111111111111";
  const files = [
    ...Array.from({ length: 24 }, (_, index) => ({
      path: `notes/Example-${index}.md`,
      bytes: Buffer.from(`Original note ${index}\n`),
      family: "notes-linked-references",
    })),
    {
      path: notePath,
      bytes: note,
      family: "notes-linked-references",
      libraryId,
    },
    { path: filePath, bytes: binary, family: "tabular-structured-files" },
  ];
  const acquired = files.map(({ path, bytes }) => ({
    path,
    size: bytes.length,
    sha256: sha256(bytes),
  }));
  const listRequest = (suffix = "") =>
    new Request(`${localOrigin}/api/library/vault${suffix}`);
  const detailRequest = listRequest();
  const sourceParams = (path) => ({
    params: Promise.resolve({ id: sha256(path) }),
  });
  try {
    const unavailable = await list.GET(listRequest());
    assert.equal(unavailable.status, 200);
    assert.equal((await unavailable.json()).available, false);

    for (const { path, bytes } of files) {
      const target = join(snapshot, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    await publishVaultArchive({
      snapshot,
      out: archive,
      acquisition: {
        version: 1,
        files: acquired,
        fingerprint: sha256(JSON.stringify(acquired)),
      },
      index: {
        version: 1,
        files: files.map(({ path, family, libraryId }) => ({
          path,
          family,
          ...(libraryId ? { libraryId } : {}),
        })),
      },
    });

    const first = await list.GET(listRequest());
    assert.match(first.headers.get("cache-control"), /no-store/);
    const firstPage = await first.json();
    assert.equal(firstPage.total, 26);
    assert.equal(firstPage.items.length, 24);
    assert.equal(firstPage.hasNext, true);
    const secondPage = await list.GET(listRequest("?page=2"));
    assert.equal((await secondPage.json()).items.length, 2);

    const query = new URLSearchParams({
      q: "研究",
      family: "notes-linked-references",
    });
    const search = await list.GET(listRequest(`?${query}`));
    const results = await search.json();
    assert.deepEqual(
      results.items.map(({ id, libraryUrl }) => ({ id, libraryUrl })),
      [{ id: sha256(notePath), libraryUrl: undefined }],
    );

    const detailResponse = await detail.GET(
      detailRequest,
      sourceParams(notePath),
    );
    const { item } = await detailResponse.json();
    assert.equal(item.preview.kind, "text");
    assert.equal(item.preview.truncated, true);
    assert.match(item.preview.text, /<script>window.fixture/);
    assert.match(item.preview.text, /https:\/\/example\.invalid/);
    assert.ok(Buffer.byteLength(item.preview.text) <= 64 * 1024);

    const original = await download.GET(detailRequest, sourceParams(filePath));
    assert.equal(original.status, 200);
    assert.match(original.headers.get("cache-control"), /no-store/);
    assert.equal(
      original.headers.get("content-type"),
      "application/octet-stream",
    );
    assert.equal(original.headers.get("x-content-type-options"), "nosniff");
    assert.match(original.headers.get("content-security-policy"), /sandbox/);
    assert.match(original.headers.get("content-disposition"), /^attachment/);
    assert.ok(
      original.headers
        .get("content-disposition")
        .includes(encodeURIComponent("圖檔.bin")),
    );
    assert.equal(original.headers.get("content-length"), String(binary.length));
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), binary);

    await writeFile(
      join(archive, "blobs", sha256(binary)),
      Buffer.alloc(binary.length),
    );
    const corrupted = await download.GET(detailRequest, sourceParams(filePath));
    assert.equal(corrupted.status, 503);
    assert.equal(
      (
        await detail.GET(detailRequest, {
          params: Promise.resolve({ id: ".." }),
        })
      ).status,
      404,
    );
  } finally {
    if (oldAssetRoot === undefined) delete process.env.MOMENTUM_ASSET_ROOT;
    else process.env.MOMENTUM_ASSET_ROOT = oldAssetRoot;
    await rm(root, { recursive: true, force: true });
  }
});
