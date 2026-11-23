import { createSyntheticMediaFixture, sha256 } from "../scripts/m20-export.mjs";

export const GENERATED_AT = "2026-11-23T12:00:00.123456Z";

export function importedGalleryFixture({ onlyMissing = false } = {}) {
  const fixture = createSyntheticMediaFixture();
  const item = fixture.contentItems[0];
  const missing = "![[missing.png|caption or presentation?]]";
  const rawReferences = onlyMissing
    ? [missing]
    : [
        "![[gallery.jpg]]",
        missing,
        "![[gallery.heic|180]]",
        "![[gallery.jpg]]",
      ];
  item.kind = "Note";
  item.originalUrl = null;
  item.originalBody = `${rawReferences.join("\n")}\n`;
  item.body = `${item.originalBody}\nAn owner edit after import.`;
  item.version = 4;
  if (onlyMissing) fixture.attachments = [];
  for (const attachment of fixture.attachments) {
    if (attachment.position > 0) attachment.position += 1;
    attachment.sourceRefs[0].field = "attachment";
  }
  const galleryOccurrences = rawReferences.map(
    (rawReference, sourcePosition) => {
      const attachment = fixture.attachments.find(
        (row) => row.position === sourcePosition,
      );
      const [rawTarget, rawPipe = null] = rawReference.slice(3, -2).split("|");
      return {
        ownerKey: "local",
        occurrenceKey: `fixture-gallery-${sourcePosition}`,
        contentItemId: item.id,
        sourceVersion: 1,
        sourceChecksumSha256: sha256(item.originalBody),
        occurrenceLocator: `line:${sourcePosition + 1}:1`,
        sourcePosition,
        rawReference,
        rawTarget,
        rawFragment: null,
        rawPipe,
        caption: null,
        altText: null,
        confirmedWidth: rawPipe === "180" ? 180 : null,
        status: attachment ? "resolved" : "unresolved",
        attachmentId: attachment?.id ?? null,
        createdAt: GENERATED_AT,
        updatedAt: GENERATED_AT,
      };
    },
  );
  const attachmentVersions = Object.fromEntries(
    fixture.attachments.map((attachment, index) => [attachment.id, index + 2]),
  );
  return {
    fixture,
    sourceItemId: item.id,
    generatedAt: GENERATED_AT,
    attachmentVersions,
    galleryOccurrences,
  };
}
