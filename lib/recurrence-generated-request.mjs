import { createHash } from "node:crypto";

/**
 * The immutable M13 materializer recipe. Keep the ordered parts unchanged:
 * existing generated workspace rows use occurrence database IDs and the
 * process labels emitted by lib/db/recurrence.ts.
 */
export function generatedRecurrenceRequestId(parts) {
  const digest = createHash("sha256")
    .update(`momentum:m13:recurrence:${parts.join("|")}`, "utf8")
    .digest();
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
