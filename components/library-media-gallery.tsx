"use client";

/* The private attachment route is a same-origin, opaque asset endpoint. */
/* eslint-disable @next/next/no-img-element */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, ImageOff } from "lucide-react";
import { ATTACHMENT_UPLOAD_SAVED_EVENT } from "../lib/attachment-outbox";
import type { AttachmentUploadReceipt } from "../lib/attachment-upload-contract";

export type LibraryGalleryAttachment = {
  id: string;
  contentItemId: string;
  sourceKey: string;
  originalReference: string;
  detectedMediaType: string;
  byteSize: number;
  position: number;
  caption: string | null;
  version: number;
  occurrenceKey?: string;
  status?: "resolved" | "unresolved" | "ambiguous";
  altText?: string | null;
  confirmedWidth?: number | null;
  sourcePosition?: number;
};

export type LibraryGalleryOccurrence = {
  occurrenceKey: string;
  sourcePosition: number;
  rawReference: string;
  rawTarget: string | null;
  rawFragment: string | null;
  rawPipe: string | null;
  caption: string | null;
  altText: string | null;
  confirmedWidth: number | null;
  status: "resolved" | "unresolved" | "ambiguous";
  attachment: LibraryGalleryAttachment | null;
};

type CaptionAttachment = Pick<
  LibraryGalleryAttachment,
  "id" | "contentItemId" | "caption" | "version"
>;

type CaptionDraft = { value: string; version: number; reviewCurrent?: true };

type CaptionNotice = {
  attachmentId: string;
  kind: "success" | "conflict" | "error" | "unconfirmed";
  text: string;
};

function orderAttachments(attachments: LibraryGalleryAttachment[]) {
  return [...attachments].sort(
    (left, right) =>
      left.position - right.position || left.id.localeCompare(right.id),
  );
}

function combineGalleryItems(
  attachments: LibraryGalleryAttachment[],
  occurrences: LibraryGalleryOccurrence[],
  itemId: string,
) {
  if (!occurrences.length) return orderAttachments(attachments);
  const referenced = new Set<string>();
  const items = occurrences.map((occurrence) => {
    if (occurrence.attachment) {
      referenced.add(occurrence.attachment.id);
      return {
        ...occurrence.attachment,
        occurrenceKey: occurrence.occurrenceKey,
        status: occurrence.status,
        altText: occurrence.altText,
        confirmedWidth: occurrence.confirmedWidth,
        sourcePosition: occurrence.sourcePosition,
      };
    }
    return {
      id: `occurrence:${occurrence.occurrenceKey}`,
      contentItemId: itemId,
      sourceKey: `occurrence:${occurrence.occurrenceKey}`,
      originalReference: occurrence.rawReference,
      detectedMediaType: "application/octet-stream",
      byteSize: 0,
      position: occurrence.sourcePosition,
      caption: occurrence.caption,
      version: 1,
      occurrenceKey: occurrence.occurrenceKey,
      status:
        occurrence.status === "resolved" ? "unresolved" : occurrence.status,
      altText: occurrence.altText,
      confirmedWidth: occurrence.confirmedWidth,
      sourcePosition: occurrence.sourcePosition,
    };
  });
  return orderAttachments([
    ...items,
    ...attachments.filter((attachment) => !referenced.has(attachment.id)),
  ]);
}

function isPlaceholder(attachment: LibraryGalleryAttachment) {
  return attachment.status !== undefined && attachment.status !== "resolved";
}

function mergeAttachmentRows(
  current: LibraryGalleryAttachment[],
  incoming: LibraryGalleryAttachment[],
  options: { partial?: boolean } = {},
) {
  const currentById = new Map(
    current.map((attachment) => [attachment.id, attachment]),
  );
  const incomingIds = new Set(incoming.map((attachment) => attachment.id));
  return orderAttachments([
    ...current.filter(isPlaceholder),
    ...(options.partial
      ? current.filter(
          (attachment) =>
            !isPlaceholder(attachment) && !incomingIds.has(attachment.id),
        )
      : []),
    ...incoming.map((attachment) => {
      const previous = currentById.get(attachment.id);
      const viewFields = previous
        ? {
            occurrenceKey: previous.occurrenceKey,
            status: previous.status,
            altText: previous.altText,
            confirmedWidth: previous.confirmedWidth,
            sourcePosition: previous.sourcePosition,
          }
        : {};
      if (!previous || attachment.version >= previous.version)
        return { ...attachment, ...viewFields };
      // A delayed reorder response may carry an older caption version. Keep
      // its position, but never let it overwrite a newer caption.
      return {
        ...attachment,
        ...viewFields,
        caption: previous.caption,
        version: previous.version,
      };
    }),
  ]);
}

function mergeCaptionAttachment(
  current: LibraryGalleryAttachment,
  incoming: CaptionAttachment,
) {
  if (incoming.version < current.version) return current;
  return { ...current, caption: incoming.caption, version: incoming.version };
}

function inlineImage(mediaType: string) {
  return mediaType === "image/png" || mediaType === "image/jpeg";
}

function mediaLabel(mediaType: string) {
  if (mediaType === "image/heic") return "HEIC image";
  if (mediaType === "video/mp4") return "MP4 video";
  if (mediaType === "application/pdf") return "PDF document";
  if (mediaType.startsWith("image/")) return "Image";
  return "Attachment";
}

export function LibraryMediaGallery({
  itemId,
  itemTitle,
  attachments,
  occurrences = [],
  attachmentReadError = false,
  occurrenceReadError = false,
  canReorder = true,
}: {
  itemId: string;
  itemTitle: string;
  attachments: LibraryGalleryAttachment[];
  occurrences?: LibraryGalleryOccurrence[];
  attachmentReadError?: boolean;
  occurrenceReadError?: boolean;
  canReorder?: boolean;
}) {
  const [orderedAttachments, setOrderedAttachments] = useState(() =>
    combineGalleryItems(attachments, occurrences, itemId),
  );
  const [activeId, setActiveId] = useState<string | null>(
    orderedAttachments[0]?.id ?? null,
  );
  const [unavailable, setUnavailable] = useState<Record<string, boolean>>({});
  const [reorderingId, setReorderingId] = useState<string | null>(null);
  const [orderMessage, setOrderMessage] = useState<string | null>(null);
  const [positionDraft, setPositionDraft] = useState("");
  const [jumpQuery, setJumpQuery] = useState("");
  const [zoom, setZoom] = useState(1);
  const [editingCaptionId, setEditingCaptionId] = useState<string | null>(null);
  const [captionDrafts, setCaptionDrafts] = useState<
    Record<string, CaptionDraft>
  >({});
  const [captionSavingId, setCaptionSavingId] = useState<string | null>(null);
  const [captionNotice, setCaptionNotice] = useState<CaptionNotice | null>(
    null,
  );
  const focusAfterCaption = useRef<{
    id: string;
    target: "edit" | "input";
  } | null>(null);
  const captionInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>(
    {},
  );
  const captionEditRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const latestAttachments = useRef(orderedAttachments);
  const focusAfterOrder = useRef<string | null>(null);
  useEffect(() => {
    latestAttachments.current = orderedAttachments;
  }, [orderedAttachments]);
  useEffect(() => {
    const onAttachmentSaved = (event: Event) => {
      const receipt = (event as CustomEvent<AttachmentUploadReceipt>).detail;
      const attachment = receipt?.attachment;
      if (!attachment || attachment.contentItemId !== itemId) return;
      setOrderedAttachments((current) =>
        mergeAttachmentRows(current, [attachment], { partial: true }),
      );
      setActiveId((current) => current ?? attachment.id);
      setOrderMessage("Attachment saved to gallery.");
    };
    window.addEventListener(ATTACHMENT_UPLOAD_SAVED_EVENT, onAttachmentSaved);
    return () =>
      window.removeEventListener(
        ATTACHMENT_UPLOAD_SAVED_EVENT,
        onAttachmentSaved,
      );
  }, [itemId]);
  useEffect(() => {
    const id = focusAfterOrder.current;
    if (!id) return;
    focusAfterOrder.current = null;
    document
      .getElementById(`gallery-select-${id}`)
      ?.focus({ preventScroll: true });
  }, [orderedAttachments]);
  useEffect(() => {
    const focus = focusAfterCaption.current;
    if (!focus || captionSavingId) return;
    focusAfterCaption.current = null;
    const element =
      focus.target === "input"
        ? captionInputRefs.current[focus.id]
        : captionEditRefs.current[focus.id];
    element?.focus({ preventScroll: true });
  }, [captionSavingId, editingCaptionId, orderedAttachments]);
  if (!orderedAttachments.length) return null;
  const selectedId =
    activeId &&
    orderedAttachments.some((attachment) => attachment.id === activeId)
      ? activeId
      : orderedAttachments[0].id;
  const activeIndex = Math.max(
    0,
    orderedAttachments.findIndex((attachment) => attachment.id === selectedId),
  );
  const active = orderedAttachments[activeIndex];
  const setIndex = (index: number) =>
    setActiveId(
      orderedAttachments[
        (index + orderedAttachments.length) % orderedAttachments.length
      ].id,
    );
  const moveAttachment = async (id: string, direction: -1 | 1) => {
    if (!canReorder || reorderingId) return;
    const currentIndex = orderedAttachments.findIndex(
      (attachment) => attachment.id === id,
    );
    if (currentIndex < 0 || isPlaceholder(orderedAttachments[currentIndex]))
      return;
    const resolvedIndexes = orderedAttachments
      .map((attachment, index) => (isPlaceholder(attachment) ? -1 : index))
      .filter((index): index is number => index >= 0);
    const resolvedIndex = resolvedIndexes.indexOf(currentIndex);
    const nextResolvedIndex = resolvedIndex + direction;
    if (
      resolvedIndex < 0 ||
      nextResolvedIndex < 0 ||
      nextResolvedIndex >= resolvedIndexes.length
    )
      return;
    const nextIndex = resolvedIndexes[nextResolvedIndex];
    if (nextIndex < 0 || nextIndex >= orderedAttachments.length) return;
    const nextOrder = [...orderedAttachments];
    const currentPosition = nextOrder[currentIndex].position;
    nextOrder[currentIndex] = {
      ...nextOrder[currentIndex],
      position: nextOrder[nextIndex].position,
    };
    nextOrder[nextIndex] = {
      ...nextOrder[nextIndex],
      position: currentPosition,
    };
    focusAfterOrder.current = id;
    setReorderingId(id);
    setOrderMessage(null);
    try {
      const response = await fetch(
        `/api/library/${encodeURIComponent(itemId)}/attachments/reorder`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedRows: orderedAttachments
              .filter((attachment) => !isPlaceholder(attachment))
              .map(({ id: attachmentId, sourceKey, position, version }) => ({
                id: attachmentId,
                sourceKey,
                position,
                version,
              })),
            nextOrder: nextOrder
              .filter((attachment) => !isPlaceholder(attachment))
              .map(({ id: attachmentId, position }) => ({
                id: attachmentId,
                position,
              })),
          }),
        },
      );
      const payload = (await response.json()) as {
        error?: string;
        gallery?: { attachments?: LibraryGalleryAttachment[] };
      };
      const galleryAttachments = payload.gallery?.attachments;
      if (!galleryAttachments) throw new Error("gallery-unavailable");
      setOrderedAttachments((current) =>
        mergeAttachmentRows(current, galleryAttachments),
      );
      setOrderMessage(
        response.status === 409
          ? "The gallery changed elsewhere. The current order is loaded; try again."
          : response.ok
            ? "Gallery order saved."
            : (payload.error ?? "Gallery order was not saved."),
      );
    } catch {
      focusAfterOrder.current = null;
      setOrderMessage(
        "The save could not be confirmed. Reload to verify the authoritative gallery order.",
      );
    } finally {
      setReorderingId(null);
    }
  };
  const moveToPosition = async () => {
    const requested = Number(positionDraft);
    if (!Number.isSafeInteger(requested) || requested < 1) return;
    const resolved = orderedAttachments.filter(
      (attachment) => !isPlaceholder(attachment),
    );
    const current = resolved.findIndex(
      (attachment) => attachment.id === selectedId,
    );
    const destination = Math.min(requested - 1, resolved.length - 1);
    if (current < 0 || destination < 0 || current === destination) return;
    const next = [...resolved];
    const [moved] = next.splice(current, 1);
    next.splice(destination, 0, moved);
    const nextOrder = next.map((attachment, index) => ({
      ...attachment,
      position: index,
    }));
    setReorderingId(selectedId);
    setOrderMessage(null);
    try {
      const response = await fetch(
        `/api/library/${encodeURIComponent(itemId)}/attachments/reorder`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedRows: resolved.map(
              ({ id, sourceKey, position, version }) => ({
                id,
                sourceKey,
                position,
                version,
              }),
            ),
            nextOrder: nextOrder.map(({ id, position }) => ({ id, position })),
          }),
        },
      );
      const payload = (await response.json()) as {
        error?: string;
        gallery?: { attachments?: LibraryGalleryAttachment[] };
      };
      if (!payload.gallery?.attachments) throw new Error("gallery-unavailable");
      setOrderedAttachments((currentRows) =>
        mergeAttachmentRows(currentRows, payload.gallery!.attachments!),
      );
      setOrderMessage(
        response.ok
          ? "Gallery order saved."
          : (payload.error ?? "Gallery order was not saved."),
      );
    } catch {
      setOrderMessage(
        "The save could not be confirmed. Reload to verify the authoritative gallery order.",
      );
    } finally {
      setReorderingId(null);
    }
  };
  const jumpToAttachment = () => {
    const needle = jumpQuery.trim().toLocaleLowerCase();
    if (!needle) return;
    const match = orderedAttachments.find((attachment) =>
      [attachment.caption, attachment.originalReference, attachment.sourceKey]
        .filter(Boolean)
        .some((value) => value!.toLocaleLowerCase().includes(needle)),
    );
    if (match) setActiveId(match.id);
  };
  const startCaptionEdit = (id: string) => {
    const attachment = latestAttachments.current.find(
      (candidate) => candidate.id === id,
    );
    if (!attachment || !canReorder || captionSavingId) return;
    setCaptionDrafts((current) =>
      id in current
        ? current
        : {
            ...current,
            [id]: {
              value: attachment.caption ?? "",
              version: attachment.version,
            },
          },
    );
    setEditingCaptionId(id);
    setCaptionNotice(null);
    focusAfterCaption.current = { id, target: "input" };
  };
  const cancelCaptionEdit = (id: string) => {
    setCaptionDrafts((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setEditingCaptionId(null);
    setCaptionNotice(null);
    focusAfterCaption.current = { id, target: "edit" };
  };
  const saveCaption = async (id: string) => {
    const draft = captionDrafts[id];
    if (!draft || !canReorder || captionSavingId) return;
    const { value, version } = draft;
    setCaptionSavingId(id);
    setCaptionNotice(null);
    try {
      const response = await fetch(
        `/api/library/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version, caption: value }),
        },
      );
      const payload = (await response.json()) as {
        error?: string;
        attachment?: CaptionAttachment;
      };
      if (!payload.attachment) {
        throw new Error(payload.error ?? "Caption was not saved.");
      }
      const saved = payload.attachment;
      setOrderedAttachments((current) =>
        current.map((candidate) =>
          candidate.id === id
            ? mergeCaptionAttachment(candidate, saved)
            : candidate,
        ),
      );
      const current = latestAttachments.current.find(
        (candidate) => candidate.id === id,
      );
      const savedIsCurrent =
        !current ||
        saved.version > current.version ||
        (saved.version === current.version &&
          saved.caption === (value || null));
      if (response.status === 409 || (response.ok && !savedIsCurrent)) {
        setCaptionDrafts((drafts) => ({
          ...drafts,
          [id]: {
            value,
            version: Math.max(saved.version, current?.version ?? 0),
            reviewCurrent: true,
          },
        }));
        setCaptionNotice({
          attachmentId: id,
          kind: "conflict",
          text: "This gallery item changed. Your draft is kept below. Review the current caption before saving again.",
        });
        focusAfterCaption.current = { id, target: "input" };
      } else if (response.ok) {
        setCaptionDrafts((drafts) => {
          const next = { ...drafts };
          delete next[id];
          return next;
        });
        setEditingCaptionId(null);
        setCaptionNotice({
          attachmentId: id,
          kind: "success",
          text: "Caption saved.",
        });
        focusAfterCaption.current = { id, target: "edit" };
      } else {
        throw new Error(payload.error ?? "Caption was not saved.");
      }
    } catch (error) {
      const unconfirmed =
        error instanceof TypeError || error instanceof SyntaxError;
      setCaptionNotice({
        attachmentId: id,
        kind: unconfirmed ? "unconfirmed" : "error",
        text: unconfirmed
          ? "Caption save could not be confirmed. Your draft is still here; reload to verify the saved caption."
          : error instanceof Error
            ? error.message
            : "Caption save could not be confirmed. Your draft is still here; reload to verify the saved caption.",
      });
      focusAfterCaption.current = { id, target: "input" };
    } finally {
      setCaptionSavingId(null);
    }
  };
  const placeholderActive = isPlaceholder(active);
  const attachmentUrl = `/api/library/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(active.id)}`;
  const unavailableActive = unavailable[active.id] === true;
  const canInline =
    !placeholderActive &&
    inlineImage(active.detectedMediaType) &&
    !unavailableActive;
  const placeholderWidth = active.confirmedWidth
    ? { maxWidth: `min(100%, ${active.confirmedWidth}px)` }
    : undefined;

  return (
    <section
      className="library-media-gallery"
      id="media-gallery"
      tabIndex={0}
      aria-labelledby="media-gallery-title"
      aria-busy={reorderingId !== null}
      onKeyDown={(event) => {
        if (
          event.target instanceof HTMLTextAreaElement ||
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLButtonElement ||
          event.target instanceof HTMLAnchorElement
        )
          return;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          setIndex(activeIndex - 1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          setIndex(activeIndex + 1);
        }
      }}
    >
      <div className="media-gallery-heading">
        <div>
          <p className="eyebrow">Source note media</p>
          <h2 id="media-gallery-title">Gallery</h2>
        </div>
        <Link
          className="detail-link"
          href={`/library/${encodeURIComponent(itemId)}#source-note`}
        >
          Back to source note
        </Link>
      </div>
      <p className="media-gallery-context">
        {orderedAttachments.length}{" "}
        {orderedAttachments.length === 1 ? "item" : "items"} in gallery order
        for {itemTitle}.
      </p>
      {(attachmentReadError || occurrenceReadError) && (
        <p className="media-gallery-order-status" role="alert">
          {attachmentReadError && occurrenceReadError
            ? "Attachments and imported gallery references are temporarily unavailable. Saved note content remains visible; reload to try again."
            : attachmentReadError
              ? "Attachments are temporarily unavailable. Saved note content remains visible; reload to try again."
              : "Imported gallery references are temporarily unavailable. The saved attachments remain visible; reload to try again."}
        </p>
      )}
      <div className="media-gallery-stage" aria-live="polite">
        <button
          type="button"
          className="media-gallery-control"
          aria-label="Previous gallery item"
          onClick={() => setIndex(activeIndex - 1)}
          disabled={orderedAttachments.length < 2}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <figure className="media-gallery-figure">
          {placeholderActive ? (
            <div
              className="media-gallery-unavailable media-gallery-occurrence-placeholder"
              role="status"
              style={placeholderWidth}
              aria-label={`${active.status === "ambiguous" ? "Ambiguous" : "Unresolved"} source media reference`}
            >
              <ImageOff aria-hidden="true" />
              <strong>
                {active.status === "ambiguous"
                  ? "Ambiguous media reference"
                  : "Media not available"}
              </strong>
              <span>{active.originalReference}</span>
              <span>
                The source reference is preserved; no asset bytes were imported.
              </span>
            </div>
          ) : canInline ? (
            <img
              src={attachmentUrl}
              style={{
                ...placeholderWidth,
                transform: `scale(${zoom})`,
                transformOrigin: "center",
              }}
              alt={
                active.altText ||
                active.caption ||
                `${mediaLabel(active.detectedMediaType)} ${activeIndex + 1} from ${itemTitle}`
              }
              onError={() =>
                setUnavailable((current) => ({ ...current, [active.id]: true }))
              }
            />
          ) : unavailableActive ? (
            <div className="media-gallery-unavailable" role="status">
              <ImageOff aria-hidden="true" />
              <strong>Asset unavailable</strong>
              <span>
                The source note is preserved, but these bytes are not available.
              </span>
            </div>
          ) : (
            <div className="media-gallery-fallback">
              <span className="media-gallery-type">
                {mediaLabel(active.detectedMediaType)}
              </span>
              <strong>Download to open this attachment</strong>
              <span>{active.originalReference}</span>
              <a
                href={attachmentUrl}
                download
                aria-label={`Download ${mediaLabel(active.detectedMediaType)}`}
              >
                <Download aria-hidden="true" />
                Download attachment
              </a>
            </div>
          )}
          <figcaption>
            <span>{active.caption || "No caption"}</span>
            <Link
              href={`/library/${encodeURIComponent(itemId)}#${active.sourcePosition !== undefined ? `source-line-${active.sourcePosition}` : "source-note"}`}
            >
              Source note · {active.originalReference}
            </Link>
          </figcaption>
          {canReorder && !placeholderActive && (
            <div className="media-gallery-caption-editor">
              {editingCaptionId === active.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveCaption(active.id);
                  }}
                >
                  <label htmlFor={`gallery-caption-input-${active.id}`}>
                    Caption
                  </label>
                  <textarea
                    id={`gallery-caption-input-${active.id}`}
                    ref={(element) => {
                      captionInputRefs.current[active.id] = element;
                    }}
                    value={
                      captionDrafts[active.id]?.value ?? active.caption ?? ""
                    }
                    maxLength={500}
                    rows={3}
                    onChange={(event) => {
                      const value = event.target.value;
                      setCaptionDrafts((current) => ({
                        ...current,
                        [active.id]: { ...current[active.id], value },
                      }));
                    }}
                    aria-describedby={`gallery-caption-help-${active.id}`}
                    disabled={captionSavingId === active.id}
                  />
                  <span id={`gallery-caption-help-${active.id}`}>
                    Up to 500 characters. Leave blank to remove the caption.
                  </span>
                  {captionDrafts[active.id]?.reviewCurrent && (
                    <p className="media-gallery-caption-current" role="status">
                      Current saved caption: {active.caption || "(none)"}
                    </p>
                  )}
                  <div className="media-gallery-caption-actions">
                    <button
                      type="submit"
                      disabled={captionSavingId === active.id}
                    >
                      {captionSavingId === active.id
                        ? "Saving…"
                        : "Save caption"}
                    </button>
                    <button
                      type="button"
                      onClick={() => cancelCaptionEdit(active.id)}
                      disabled={captionSavingId === active.id}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  ref={(element) => {
                    captionEditRefs.current[active.id] = element;
                  }}
                  id={`gallery-caption-edit-${active.id}`}
                  type="button"
                  onClick={() => startCaptionEdit(active.id)}
                  disabled={captionSavingId !== null}
                >
                  Edit caption
                </button>
              )}
              {captionNotice?.attachmentId === active.id && (
                <p
                  className={`media-gallery-caption-status media-gallery-caption-status-${captionNotice.kind}`}
                  role={captionNotice.kind === "error" ? "alert" : "status"}
                >
                  {captionNotice.text}
                </p>
              )}
            </div>
          )}
        </figure>
        <button
          type="button"
          className="media-gallery-control"
          aria-label="Next gallery item"
          onClick={() => setIndex(activeIndex + 1)}
          disabled={orderedAttachments.length < 2}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      <div className="media-gallery-position" aria-live="polite">
        Item {activeIndex + 1} of {orderedAttachments.length}
      </div>
      <div
        className="media-gallery-tools"
        role="group"
        aria-label="Gallery tools"
      >
        <label htmlFor="gallery-jump">Jump to attachment</label>
        <input
          id="gallery-jump"
          type="search"
          value={jumpQuery}
          placeholder="Caption or filename"
          onChange={(event) => setJumpQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") jumpToAttachment();
          }}
        />
        <button
          type="button"
          className="secondary-button"
          onClick={jumpToAttachment}
        >
          Find
        </button>
        {canReorder && !placeholderActive && (
          <>
            <label htmlFor="gallery-position">Move to position</label>
            <input
              id="gallery-position"
              type="number"
              min={1}
              max={
                orderedAttachments.filter(
                  (attachment) => !isPlaceholder(attachment),
                ).length
              }
              value={positionDraft}
              onChange={(event) => setPositionDraft(event.target.value)}
            />
            <button
              type="button"
              className="secondary-button"
              onClick={() => void moveToPosition()}
              disabled={Boolean(reorderingId)}
            >
              Move
            </button>
          </>
        )}
        {canInline && (
          <>
            <span>Zoom</span>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setZoom((value) => Math.max(1, value - 0.25))}
              disabled={zoom <= 1}
            >
              −
            </button>
            <output aria-label="Image zoom">{Math.round(zoom * 100)}%</output>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setZoom((value) => Math.min(3, value + 0.25))}
              disabled={zoom >= 3}
            >
              +
            </button>
          </>
        )}
      </div>
      {canReorder && orderMessage && (
        <p className="media-gallery-order-status" role="status">
          {orderMessage}
        </p>
      )}
      {canReorder && orderedAttachments.length > 1 && (
        <div
          className="media-gallery-thumbs"
          role="group"
          aria-label="Gallery items and order controls"
        >
          {orderedAttachments.map((attachment, index) => {
            const label =
              attachment.caption?.trim() || `gallery item ${index + 1}`;
            const moving = reorderingId === attachment.id;
            const resolvedIndexes = orderedAttachments
              .map((candidate, candidateIndex) =>
                isPlaceholder(candidate) ? -1 : candidateIndex,
              )
              .filter(
                (candidateIndex): candidateIndex is number =>
                  candidateIndex >= 0,
              );
            const resolvedIndex = resolvedIndexes.indexOf(index);
            const fixed = isPlaceholder(attachment);
            return (
              <div className="media-gallery-thumb" key={attachment.id}>
                <button
                  id={`gallery-select-${attachment.id}`}
                  type="button"
                  className="media-gallery-thumb-select"
                  aria-pressed={index === activeIndex}
                  aria-label={`Show gallery item ${index + 1}`}
                  onClick={() => setIndex(index)}
                >
                  {index + 1}
                </button>
                <div className="media-gallery-thumb-order">
                  <button
                    type="button"
                    aria-label={`Move earlier for ${label}`}
                    onClick={() => void moveAttachment(attachment.id, -1)}
                    disabled={
                      fixed ||
                      moving ||
                      reorderingId !== null ||
                      resolvedIndex <= 0
                    }
                  >
                    Move earlier
                  </button>
                  <button
                    type="button"
                    aria-label={`Move later for ${label}`}
                    onClick={() => void moveAttachment(attachment.id, 1)}
                    disabled={
                      fixed ||
                      moving ||
                      reorderingId !== null ||
                      resolvedIndex < 0 ||
                      resolvedIndex === resolvedIndexes.length - 1
                    }
                  >
                    Move later
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
