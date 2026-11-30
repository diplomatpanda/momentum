import assert from "node:assert/strict";
import test from "node:test";

const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const { createAttachmentUploadRecord } = await jiti.import(
  "../lib/attachment-outbox.ts",
);

test("browser upload record preserves exact original bytes and identity", async () => {
  const bytes = Buffer.from(
    "synthetic png bytes with exif-like tail\0\u0001",
    "utf8",
  );
  const file = new File([bytes], "photo.png", { type: "image/png" });
  const record = await createAttachmentUploadRecord({
    itemId: "22222222-2222-4222-8222-222222222222",
    file,
    position: 0,
    requestId: "11111111-1111-4111-8111-111111111111",
  });
  assert.deepEqual(Buffer.from(await record.originalBlob.arrayBuffer()), bytes);
  assert.deepEqual(Buffer.from(await record.packedBlob.arrayBuffer()), bytes);
  assert.equal(record.originalChecksumSha256, record.checksumSha256);
  assert.equal(record.originalByteSize, record.byteSize);
  assert.equal(record.compressionApplied, false);
});
