/**
 * Capture limits are byte limits, rather than JavaScript character limits.
 * This keeps the API and the browser outbox on the same boundary for emoji
 * and other multi-byte input.
 */
export const CAPTURE_TEXT_MAX_BYTES = 64 * 1024;
export const CAPTURE_CONTEXT_MAX_BYTES = 16 * 1024;
export const CAPTURE_REQUEST_MAX_BYTES = 128 * 1024;

export function utf8ByteLength(value: string) {
  return new TextEncoder().encode(value).byteLength;
}

export function captureSizeError(text: string, context = "") {
  if (utf8ByteLength(text) > CAPTURE_TEXT_MAX_BYTES)
    return `Capture text exceeds the ${CAPTURE_TEXT_MAX_BYTES / 1024} KiB limit.`;
  if (utf8ByteLength(context) > CAPTURE_CONTEXT_MAX_BYTES)
    return `Capture context exceeds the ${CAPTURE_CONTEXT_MAX_BYTES / 1024} KiB limit.`;
  return null;
}
