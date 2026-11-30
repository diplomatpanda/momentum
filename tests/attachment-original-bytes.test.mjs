import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const { createAttachmentUploadRecord } = await jiti.import(
  "../lib/attachment-outbox.ts",
);

test("browser upload record preserves exact original bytes and identity", async () => {
  const bytes = Buffer.from(
    "synthetic png bytes with exif-like tail\0\u0001".repeat(100),
    "utf8",
  );
  const file = new File([bytes], "photo.png", { type: "image/png" });
  const record = await createAttachmentUploadRecord({
    itemId: "22222222-2222-4222-8222-222222222222",
    file,
    position: 0,
    requestId: "11111111-1111-4111-8111-111111111111",
  });
  const packed = Buffer.from(await record.packedBlob.arrayBuffer());
  assert.deepEqual(
    Buffer.from(await record.originalBlob.arrayBuffer()),
    packed,
  );
  const unpacked = record.compressionApplied
    ? Buffer.from(
        await new Response(
          record.packedBlob
            .stream()
            .pipeThrough(new DecompressionStream("gzip")),
        ).arrayBuffer(),
      )
    : packed;
  assert.deepEqual(unpacked, bytes);
  assert.equal(
    record.originalChecksumSha256,
    createHash("sha256").update(bytes).digest("hex"),
  );
  assert.equal(record.originalByteSize, bytes.length);
  assert.equal(record.compressionApplied, packed.length < bytes.length);
});
