import assert from "node:assert/strict";
import test from "node:test";
import {
  ATTACHMENT_UPLOAD_MAX_BYTES,
  isAttachmentUploadReceipt,
  validateAttachmentUploadMetadata,
} from "../lib/attachment-upload-contract.ts";

const uuid = "11111111-1111-4111-8111-111111111111";
const checksum = "a".repeat(64);

function metadata(overrides = {}) {
  return {
    requestId: uuid,
    itemId: "22222222-2222-4222-8222-222222222222",
    sourceKey: `upload:${uuid}`,
    originalReference: "photo.png",
    sourceMediaType: "image/png",
    detectedMediaType: "image/png",
    checksumSha256: checksum,
    byteSize: 32,
    position: 0,
    caption: null,
    ...overrides,
  };
}

test("attachment upload metadata is bounded and rejects path-like references", () => {
  assert.equal(validateAttachmentUploadMetadata(metadata()), true);
  assert.equal(
    validateAttachmentUploadMetadata(
      metadata({ byteSize: ATTACHMENT_UPLOAD_MAX_BYTES + 1 }),
    ),
    false,
  );
  assert.equal(
    validateAttachmentUploadMetadata(
      metadata({ originalReference: "../photo.png" }),
    ),
    false,
  );
  assert.equal(
    validateAttachmentUploadMetadata(
      metadata({ sourceKey: "attachments/photo.png" }),
    ),
    false,
  );
  assert.equal(
    validateAttachmentUploadMetadata(metadata({ caption: "x\0y" })),
    false,
  );
});

test("attachment receipts require the server's canonical row", () => {
  const receipt = {
    requestId: uuid,
    attachment: {
      id: "33333333-3333-4333-8333-333333333333",
      contentItemId: "22222222-2222-4222-8222-222222222222",
      sourceKey: `upload:${uuid}`,
      originalReference: "photo.png",
      detectedMediaType: "image/png",
      byteSize: 32,
      position: 0,
      caption: null,
      version: 1,
    },
  };
  assert.equal(isAttachmentUploadReceipt(receipt), true);
  assert.equal(
    isAttachmentUploadReceipt({ ...receipt, requestId: "bad" }),
    false,
  );
  assert.equal(
    isAttachmentUploadReceipt({
      ...receipt,
      attachment: { ...receipt.attachment, version: 0 },
    }),
    false,
  );
});
