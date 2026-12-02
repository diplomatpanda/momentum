import { notFound } from "next/navigation";
import Link from "next/link";
import LibraryItemEditor, {
  type LibraryEditorItem,
} from "../../../components/library-item-editor";
import { listContentItemAttachments } from "../../../lib/db/attachments";
import {
  listGalleryOccurrences,
  type GalleryOccurrenceView,
} from "../../../lib/db/gallery-occurrences";
import { getContentItem } from "../../../lib/db/library";
import { getLibraryPreview } from "../../../lib/db/previews";
import { isItemId } from "../../../lib/db/http";
import {
  listBacklinkNoteRelations,
  listForwardNoteRelations,
} from "../../../lib/db/note-relations";
import { LibraryNoteGraph } from "../../../components/library-note-graph";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Library item" };
export default async function LibraryItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ passage?: string }>;
}) {
  const { id } = await params;
  const passage = (await searchParams)?.passage;
  if (!isItemId(id)) notFound();
  let item;
  try {
    item = await getContentItem(id, "all");
  } catch {
    return (
      <section className="library-detail">
        <h1>Library unavailable</h1>
        <p>Reload to try again.</p>
        <Link href="/library">Back to Library</Link>
      </section>
    );
  }
  if (!item) notFound();
  const editorItem: LibraryEditorItem = {
    id: item.id,
    kind: item.kind,
    title: item.title,
    body: item.body,
    originalUrl: item.originalUrl,
    userComment: item.userComment,
    tags:
      "tags" in item && Array.isArray(item.tags)
        ? item.tags.filter((tag): tag is string => typeof tag === "string")
        : [],
    status: item.status === "archived" ? "archived" : "active",
    version: item.version,
  };
  const [preview, attachmentResult, forwardResult, backlinkResult] =
    await Promise.all([
      item.noteSubtypes.includes("link")
        ? getLibraryPreview(id).catch(() => null)
        : Promise.resolve(null),
      listContentItemAttachments(id)
        .then((items) => ({ items, failed: false }))
        .catch(() => ({ items: [], failed: true })),
      listForwardNoteRelations(id)
        .then((items) => ({ items, failed: false }))
        .catch(() => ({ items: [], failed: true })),
      listBacklinkNoteRelations(id)
        .then((items) => ({ items, failed: false }))
        .catch(() => ({ items: [], failed: true })),
    ]);
  const attachments = attachmentResult.items;
  const attachmentReadError = attachmentResult.failed;
  const forward = forwardResult.items;
  const backlinks = backlinkResult.items;
  const relationReadError = forwardResult.failed || backlinkResult.failed;
  let occurrences: GalleryOccurrenceView[] = [];
  let occurrenceReadError = false;
  try {
    occurrences = await listGalleryOccurrences(id);
  } catch {
    occurrenceReadError = true;
  }
  return (
    <>
      {passage && (
        <section className="workspace-panel" id="checkpoint-passage">
          <h2>Linked checkpoint passage</h2>
          <blockquote>{passage}</blockquote>
        </section>
      )}
      <LibraryItemEditor
        key={`${id}:${item.version}`}
        initialItem={editorItem}
        preview={
          item.noteSubtypes.includes("link") && item.originalUrl
            ? {
                itemId: id,
                sourceUrl: item.originalUrl,
                initialPreview: preview,
              }
            : undefined
        }
        gallery={{
          itemId: id,
          itemTitle: item.title,
          attachments: attachments.map((attachment) => ({
            id: attachment.id,
            contentItemId: attachment.contentItemId,
            sourceKey: attachment.sourceKey,
            originalReference: attachment.originalReference,
            detectedMediaType: attachment.detectedMediaType,
            byteSize: attachment.byteSize,
            position: attachment.position,
            caption: attachment.caption,
            version: attachment.version,
          })),
          occurrences: occurrences.map((occurrence) => ({
            occurrenceKey: occurrence.occurrenceKey,
            sourcePosition: occurrence.sourcePosition,
            rawReference: occurrence.rawReference,
            rawTarget: occurrence.rawTarget,
            rawFragment: occurrence.rawFragment,
            rawPipe: occurrence.rawPipe,
            caption: occurrence.caption,
            altText: occurrence.altText,
            confirmedWidth: occurrence.confirmedWidth,
            status: occurrence.status as
              "resolved" | "unresolved" | "ambiguous",
            attachment: occurrence.attachment
              ? {
                  id: occurrence.attachment.id,
                  contentItemId: occurrence.attachment.contentItemId,
                  sourceKey: occurrence.attachment.sourceKey,
                  originalReference: occurrence.attachment.originalReference,
                  detectedMediaType: occurrence.attachment.detectedMediaType,
                  byteSize: occurrence.attachment.byteSize,
                  position: occurrence.attachment.position,
                  caption: occurrence.attachment.caption,
                  version: occurrence.attachment.version,
                }
              : null,
          })),
          attachmentReadError,
          occurrenceReadError,
        }}
      >
        <LibraryNoteGraph
          forward={forward}
          backlinks={backlinks}
          readError={relationReadError}
        />
      </LibraryItemEditor>
    </>
  );
}
