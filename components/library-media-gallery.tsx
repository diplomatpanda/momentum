"use client";

/* The private attachment route is a same-origin, opaque asset endpoint. */
/* eslint-disable @next/next/no-img-element */

import { useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, ImageOff } from "lucide-react";

export type LibraryGalleryAttachment = {
  id: string;
  contentItemId: string;
  originalReference: string;
  detectedMediaType: string;
  byteSize: number;
  position: number;
  caption: string | null;
};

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
}: {
  itemId: string;
  itemTitle: string;
  attachments: LibraryGalleryAttachment[];
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [unavailable, setUnavailable] = useState<Record<string, boolean>>({});
  if (!attachments.length) return null;
  const active = attachments[Math.min(activeIndex, attachments.length - 1)];
  const setIndex = (index: number) =>
    setActiveIndex((index + attachments.length) % attachments.length);
  const attachmentUrl = `/api/library/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(active.id)}`;
  const unavailableActive = unavailable[active.id] === true;
  const canInline = inlineImage(active.detectedMediaType) && !unavailableActive;

  return (
    <section
      className="library-media-gallery"
      id="media-gallery"
      tabIndex={0}
      aria-labelledby="media-gallery-title"
      onKeyDown={(event) => {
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
          href={`/library/${encodeURIComponent(itemId)}`}
        >
          Back to source note
        </Link>
      </div>
      <p className="media-gallery-context">
        {attachments.length} {attachments.length === 1 ? "item" : "items"} in
        source order for {itemTitle}.
      </p>
      <div className="media-gallery-stage" aria-live="polite">
        <button
          type="button"
          className="media-gallery-control"
          aria-label="Previous gallery item"
          onClick={() => setIndex(activeIndex - 1)}
          disabled={attachments.length < 2}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <figure className="media-gallery-figure">
          {canInline ? (
            <img
              src={attachmentUrl}
              alt={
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
            <Link href={`/library/${encodeURIComponent(itemId)}#media-gallery`}>
              Source note · {active.originalReference}
            </Link>
          </figcaption>
        </figure>
        <button
          type="button"
          className="media-gallery-control"
          aria-label="Next gallery item"
          onClick={() => setIndex(activeIndex + 1)}
          disabled={attachments.length < 2}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      <div className="media-gallery-position" aria-live="polite">
        Item {activeIndex + 1} of {attachments.length}
      </div>
      {attachments.length > 1 && (
        <div
          className="media-gallery-thumbs"
          role="tablist"
          aria-label="Gallery items"
        >
          {attachments.map((attachment, index) => (
            <button
              type="button"
              role="tab"
              aria-selected={index === activeIndex}
              aria-label={`Show gallery item ${index + 1}`}
              key={attachment.id}
              onClick={() => setIndex(index)}
            >
              {index + 1}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
