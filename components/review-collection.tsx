"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type {
  ReviewCollectionActionResult,
  ReviewCollectionCandidate,
  ReviewCollectionDecision,
  ReviewCollectionView,
} from "../lib/collections";

type GeneratedCollection = {
  collectionId: string;
  collectionVersion: number;
  definition: Record<string, unknown>;
  sourceEvidence: {
    status: "resolved" | "unresolved";
    sourceItemId: string | null;
    sourceItemVersion: number | null;
  };
  filterFingerprint: string;
  sourceEvidenceChecksum: string;
  previewFingerprint: string;
  refreshedAt: string;
};

type CollectionWithGenerated = ReviewCollectionView & {
  generated?: GeneratedCollection | null;
};

type GeneratedPreview = {
  status: "ok" | "missing_canonical_mapping";
  filterFingerprint: string;
  sourceEvidence: Record<string, unknown>;
  preview: {
    collectionVersion: number;
    sourceEvidenceChecksum: string;
    candidateFingerprint: string;
    previewFingerprint: string;
    candidates: {
      items: Array<{
        itemId: string;
        explanation?: string;
      }>;
    };
    diff: {
      add: string[];
      retain: string[];
      remove: string[];
      move?: { itemId: string; from: number; to: number }[];
    };
    limited?: boolean;
  };
};

function savedRuleValue(
  generated: GeneratedCollection | null | undefined,
  property: "stage" | "direction",
) {
  const definition = generated?.definition;
  if (!definition) return property === "direction" ? "asc" : "";
  if (property === "direction") {
    const sort = Array.isArray(definition.sort) ? definition.sort[0] : null;
    return sort &&
      typeof sort === "object" &&
      (sort as Record<string, unknown>).direction === "desc"
      ? "desc"
      : "asc";
  }
  const clause = Array.isArray(definition.clauses)
    ? definition.clauses.find(
        (entry) =>
          entry &&
          typeof entry === "object" &&
          (entry as Record<string, unknown>).property === "stage",
      )
    : null;
  return clause &&
    typeof clause === "object" &&
    typeof (clause as Record<string, unknown>).value === "string"
    ? ((clause as Record<string, unknown>).value as string)
    : "";
}

function activeMembers(view: ReviewCollectionView) {
  return view.members
    .filter((member) => member.memberStatus === "active")
    .sort(
      (left, right) =>
        left.position - right.position || left.id.localeCompare(right.id),
    );
}

export function ReviewCollection({
  initial,
  candidates,
}: {
  initial: ReviewCollectionView;
  candidates: ReviewCollectionCandidate[];
}) {
  const [view, setView] = useState<CollectionWithGenerated>(initial);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [candidateQuery, setCandidateQuery] = useState("");
  const [candidateCatalog, setCandidateCatalog] = useState(candidates);
  const [candidateSearchBusy, setCandidateSearchBusy] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceNoteId, setSourceNoteId] = useState(
    () =>
      (initial as CollectionWithGenerated).generated?.sourceEvidence
        .sourceItemId ?? "",
  );
  const [stage, setStage] = useState(() =>
    savedRuleValue((initial as CollectionWithGenerated).generated, "stage"),
  );
  const [direction, setDirection] = useState<"asc" | "desc">(
    () =>
      savedRuleValue(
        (initial as CollectionWithGenerated).generated,
        "direction",
      ) as "asc" | "desc",
  );
  const [preview, setPreview] = useState<GeneratedPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewConfirmed, setPreviewConfirmed] = useState(false);
  const [sessionDecisions, setSessionDecisions] = useState(0);
  const [positionDrafts, setPositionDrafts] = useState<Record<string, string>>(
    {},
  );
  const [ruleEditorOpen, setRuleEditorOpen] = useState(false);
  const previewSequence = useRef(0);
  const members = activeMembers(view);
  const archived = view.status === "archived";
  const isMovementCollection = view.managed === "movement";
  const isGeneratedCollection = Boolean(view.generated);
  const sourceNotes = candidates.filter((item) => item.kind === "Note");
  const availableCandidates = candidateCatalog
    .filter((item) => !members.some((member) => member.itemId === item.id))
    .filter((item) => {
      const query = candidateQuery.trim().toLowerCase();
      return (
        !query ||
        item.title.toLowerCase().includes(query) ||
        item.kind.toLowerCase().includes(query)
      );
    });

  useEffect(() => {
    const query = candidateQuery.trim();
    if (!query) return;
    const controller = new AbortController();
    void Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return null;
        setCandidateSearchBusy(true);
        return fetch(
          `/api/collections/${encodeURIComponent(view.id)}/candidates?query=${encodeURIComponent(query)}`,
          { signal: controller.signal },
        );
      })
      .then(async (response) => {
        if (!response) return;
        if (!response.ok) throw new Error("Could not search saved items.");
        const result = (await response.json()) as {
          candidates?: ReviewCollectionCandidate[];
        };
        if (!Array.isArray(result.candidates)) return;
        setCandidateCatalog((current) => {
          const byId = new Map(current.map((item) => [item.id, item]));
          result.candidates?.forEach((item) => byId.set(item.id, item));
          return [...byId.values()];
        });
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError")
          return;
        setError(
          caught instanceof Error
            ? caught.message
            : "Could not search saved items.",
        );
      })
      .finally(() => setCandidateSearchBusy(false));
    return () => controller.abort();
  }, [candidateQuery, view.id]);

  function invalidatePreview() {
    previewSequence.current += 1;
    setPreview(null);
    setPreviewConfirmed(false);
  }

  function definition() {
    return {
      version: 1,
      kind: "property-filter",
      clauses: [{ property: "stage", operator: "equals", value: stage.trim() }],
      sort: [{ property: "priority", direction }],
      limit: 100,
    };
  }

  async function previewGenerated() {
    const sourceNote = sourceNotes.find((item) => item.id === sourceNoteId);
    if (!stage.trim()) return;
    const sequence = previewSequence.current;
    setPreviewBusy(true);
    setPreview(null);
    setPreviewConfirmed(false);
    setError(null);
    try {
      const response = await fetch(
        `/api/collections/${view.id}/generated-preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            definition: definition(),
            ...(sourceNote
              ? {
                  sourceNote: {
                    id: sourceNote.id,
                    version: sourceNote.version,
                  },
                }
              : {}),
          }),
        },
      );
      const result = (await response.json()) as
        GeneratedPreview | { error?: string };
      if (!response.ok || !("preview" in result))
        throw new Error("error" in result ? result.error : "Preview failed.");
      if (sequence === previewSequence.current) setPreview(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Preview failed.");
    } finally {
      setPreviewBusy(false);
    }
  }

  async function applyGenerated() {
    if (!preview || !previewConfirmed) return;
    setBusy("generated_refresh");
    setError(null);
    try {
      const response = await fetch(`/api/collections/${view.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          action: "generated_refresh",
          confirmed: true,
          collectionVersion: preview.preview.collectionVersion,
          definition: definition(),
          sourceEvidence: preview.sourceEvidence,
          filterFingerprint: preview.filterFingerprint,
          sourceEvidenceChecksum: preview.preview.sourceEvidenceChecksum,
          candidateFingerprint: preview.preview.candidateFingerprint,
          previewFingerprint: preview.preview.previewFingerprint,
          items: preview.preview.candidates.items,
        }),
      });
      const result = (await response.json()) as
        ReviewCollectionActionResult | { error?: string };
      if (!response.ok || !("collection" in result))
        throw new Error(
          "error" in result ? result.error : "Generated refresh failed.",
        );
      setView(result.collection as CollectionWithGenerated);
      setRuleEditorOpen(false);
      setPreview(null);
      setPreviewConfirmed(false);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Generated refresh failed.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function refreshSavedRule() {
    if (!view.generated) return;
    setBusy("generated_refresh");
    setError(null);
    try {
      const response = await fetch(`/api/collections/${view.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          collectionVersion: view.version,
          action: "generated_refresh",
          useSavedRule: true,
        }),
      });
      const result = (await response.json()) as
        ReviewCollectionActionResult | { error?: string };
      if (!response.ok || !("collection" in result))
        throw new Error(
          "error" in result ? result.error : "Generated refresh failed.",
        );
      setView(result.collection as CollectionWithGenerated);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Generated refresh failed.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function action(
    actionName:
      "add" | "reorder" | "decision" | "remove" | "archive" | "restore",
    details: Record<string, unknown> = {},
    collectionVersion = view.version,
  ): Promise<CollectionWithGenerated | null> {
    invalidatePreview();
    const requestId = crypto.randomUUID();
    setBusy(actionName);
    setError(null);
    try {
      const response = await fetch(`/api/collections/${view.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId,
          action: actionName,
          collectionVersion,
          ...details,
        }),
      });
      const result = (await response.json()) as
        ReviewCollectionActionResult | { error?: string };
      if (!response.ok || !("collection" in result))
        throw new Error(
          "error" in result ? result.error : "Collection update failed.",
        );
      const next = result.collection as CollectionWithGenerated;
      setView(next);
      return next;
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Collection update failed.",
      );
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function decide(
    memberId: string,
    decision: ReviewCollectionDecision,
    itemVersion: number,
    memberVersion: number,
  ) {
    const member = view.members.find((candidate) => candidate.id === memberId);
    if (!member) return;
    const next = await action("decision", {
      itemId: member.itemId,
      itemVersion,
      memberVersion,
      decision,
    });
    if (next) setSessionDecisions((count) => count + 1);
  }

  async function move(memberId: string, direction: -1 | 1) {
    const index = members.findIndex((member) => member.id === memberId);
    const next = index + direction;
    if (index < 0 || next < 0 || next >= members.length) return;
    const orderedItemIds = members.map((member) => member.itemId);
    [orderedItemIds[index], orderedItemIds[next]] = [
      orderedItemIds[next],
      orderedItemIds[index],
    ];
    await action("reorder", { orderedItemIds });
  }

  async function moveToPosition(memberId: string) {
    const index = members.findIndex((member) => member.id === memberId);
    const requested = Number(positionDrafts[memberId]);
    if (
      index < 0 ||
      !Number.isSafeInteger(requested) ||
      requested < 1 ||
      requested > members.length
    )
      return;
    const orderedItemIds = members.map((member) => member.itemId);
    const [itemId] = orderedItemIds.splice(index, 1);
    orderedItemIds.splice(requested - 1, 0, itemId);
    await action("reorder", { orderedItemIds });
    setPositionDrafts((current) => ({ ...current, [memberId]: "" }));
  }

  function resumeFirstUnreviewed() {
    const first = members.find((member) => member.decision === "pending");
    if (!first) return;
    document
      .getElementById(`collection-member-${first.id}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
    document.getElementById(`collection-accept-${first.id}`)?.focus();
  }

  async function addSelected(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ids = [...selectedItemIds];
    if (!ids.length) return;
    const failedIds: string[] = [];
    let collectionVersion = view.version;
    let position = members.length + 1;
    for (const itemId of ids) {
      const candidate = candidateCatalog.find((item) => item.id === itemId);
      if (!candidate) {
        failedIds.push(itemId);
        continue;
      }
      const next = await action(
        "add",
        {
          itemId: candidate.id,
          itemVersion: candidate.version,
          position,
        },
        collectionVersion,
      );
      if (!next) {
        failedIds.push(itemId);
        continue;
      }
      collectionVersion = next.version;
      position = activeMembers(next).length + 1;
    }
    setSelectedItemIds(failedIds);
    if (failedIds.length) {
      setError(
        `${failedIds.length} item${failedIds.length === 1 ? "" : "s"} could not be added. They remain selected so you can retry.`,
      );
    }
  }

  const generatedRule = (
    <section
      className="collection-generated"
      aria-labelledby="generated-heading"
    >
      {view.generated && (
        <div className="collection-generated-saved" role="status">
          <strong>Saved rule available</strong>
          <span>
            Last refreshed{" "}
            {new Date(view.generated.refreshedAt).toLocaleString()}
          </span>
          <button
            type="button"
            className="button button-ghost"
            disabled={archived || busy !== null || previewBusy}
            onClick={() => void refreshSavedRule()}
          >
            {busy === "generated_refresh"
              ? "Refreshing…"
              : "Refresh using saved rule"}
          </button>
        </div>
      )}
      <div className="collection-generated-editor">
        <div className="collection-generated-heading">
          <h2 id="generated-heading">Generated review rule</h2>
          <button
            type="button"
            className="collection-generated-toggle"
            aria-expanded={ruleEditorOpen}
            aria-controls="generated-rule-editor"
            onClick={() => setRuleEditorOpen((open) => !open)}
          >
            <span className="eyebrow">Generated collection</span>
            <span>{ruleEditorOpen ? "Hide rule editor" : "Edit rule"}</span>
          </button>
        </div>
        {ruleEditorOpen && (
          <div
            id="generated-rule-editor"
            className="collection-generated-panel"
          >
            <div className="collection-generated-body">
              <p className="screen-description">
                Filter by review stage, sort by priority, and cap the result at
                100 items. Nothing changes until you confirm the preview.
              </p>
            </div>
            <div className="collection-generated-fields">
              <label htmlFor="generated-source-note">
                Source note (optional)
              </label>
              <select
                id="generated-source-note"
                value={sourceNoteId}
                disabled={archived || previewBusy || busy !== null}
                onChange={(event) => {
                  invalidatePreview();
                  setSourceNoteId(event.target.value);
                }}
              >
                <option value="">No linked source</option>
                {sourceNotes.map((note) => (
                  <option value={note.id} key={note.id}>
                    {note.title} · v{note.version}
                  </option>
                ))}
              </select>
              <label htmlFor="generated-stage">Review stage</label>
              <input
                id="generated-stage"
                value={stage}
                maxLength={80}
                placeholder="e.g. ready"
                disabled={archived || previewBusy || busy !== null}
                onChange={(event) => {
                  invalidatePreview();
                  setStage(event.target.value);
                }}
              />
              <label htmlFor="generated-direction">Priority order</label>
              <select
                id="generated-direction"
                value={direction}
                disabled={archived || previewBusy || busy !== null}
                onChange={(event) => {
                  invalidatePreview();
                  setDirection(event.target.value as "asc" | "desc");
                }}
              >
                <option value="asc">Lowest first</option>
                <option value="desc">Highest first</option>
              </select>
              <button
                type="button"
                className="button button-primary"
                disabled={
                  archived || previewBusy || busy !== null || !stage.trim()
                }
                onClick={() => void previewGenerated()}
              >
                {previewBusy ? "Building preview…" : "Preview changes"}
              </button>
            </div>
            {preview && (
              <div className="collection-generated-preview" aria-live="polite">
                <strong>
                  {preview.status === "ok"
                    ? "Preview ready"
                    : "Source mapping unavailable"}
                </strong>
                <p>
                  {preview.preview.diff.add.length} to add ·{" "}
                  {preview.preview.diff.retain.length} to keep ·{" "}
                  {preview.preview.diff.remove.length} to remove
                  {preview.preview.diff.move?.length
                    ? ` · ${preview.preview.diff.move.length} to move`
                    : ""}
                  .
                </p>
                <div
                  className="collection-diff-groups"
                  aria-label="Generated collection changes"
                >
                  <div>
                    <strong>Added</strong>
                    <span>
                      {preview.preview.diff.add.length} matching items
                    </span>
                    {preview.preview.diff.add.length > 0 && (
                      <ul>
                        {preview.preview.diff.add.slice(0, 8).map((id) => {
                          const candidate =
                            preview.preview.candidates.items.find(
                              (item) => item.itemId === id,
                            );
                          const item = candidateCatalog.find(
                            (entry) => entry.id === id,
                          );
                          return (
                            <li key={id}>
                              {item?.title ?? id}
                              {candidate?.explanation && (
                                <small>{candidate.explanation}</small>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                  <div>
                    <strong>Retained</strong>
                    <span>
                      {preview.preview.diff.retain.length} matching items
                    </span>
                    {preview.preview.diff.retain.length > 0 && (
                      <ul>
                        {preview.preview.diff.retain.slice(0, 8).map((id) => (
                          <li key={id}>
                            {candidateCatalog.find((entry) => entry.id === id)
                              ?.title ?? id}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div>
                    <strong>Removed</strong>
                    <span>
                      {preview.preview.diff.remove.length} no longer match
                    </span>
                    {preview.preview.diff.remove.length > 0 && (
                      <ul>
                        {preview.preview.diff.remove.slice(0, 8).map((id) => (
                          <li key={id}>
                            {candidateCatalog.find((entry) => entry.id === id)
                              ?.title ?? id}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
                {preview.preview.limited && (
                  <p role="status">
                    Only the first 100 matching items are shown.
                  </p>
                )}
                {preview.status === "ok" && (
                  <label className="collection-generated-confirm">
                    <input
                      type="checkbox"
                      checked={previewConfirmed}
                      onChange={(event) =>
                        setPreviewConfirmed(event.target.checked)
                      }
                    />
                    I reviewed these exact changes.
                  </label>
                )}
                <button
                  type="button"
                  className="button button-primary"
                  disabled={
                    archived ||
                    busy !== null ||
                    preview.status !== "ok" ||
                    !previewConfirmed
                  }
                  onClick={() => void applyGenerated()}
                >
                  {busy === "generated_refresh"
                    ? "Applying…"
                    : "Confirm refresh"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );

  return (
    <section className="collection-review" aria-labelledby="collection-title">
      <div className="collection-review-header">
        <div>
          <span className="eyebrow">
            {isMovementCollection
              ? "Movement Review inbox"
              : isGeneratedCollection
                ? "Generated review collection"
                : "Manual review collection"}
          </span>
          <h1 id="collection-title">{view.name}</h1>
          <p className="screen-description">
            Canonical Library items stay in their saved order while your review
            decisions remain separate.
          </p>
        </div>
        <div className="collection-review-actions">
          <span
            className={`status-pill status-${archived ? "muted" : "green"}`}
          >
            {archived ? "Archived" : "Active"}
          </span>
          {isMovementCollection ? (
            <Link className="secondary-button" href="/movement/review">
              Open Movement Review
            </Link>
          ) : (
            <button
              type="button"
              className="secondary-button"
              disabled={busy !== null}
              onClick={() => void action(archived ? "restore" : "archive")}
            >
              {archived ? "Restore collection" : "Archive collection"}
            </button>
          )}
        </div>
      </div>
      <div
        className="collection-session-tools"
        role="group"
        aria-label="Collection review session"
      >
        <button
          type="button"
          className="secondary-button"
          onClick={resumeFirstUnreviewed}
          disabled={!members.some((member) => member.decision === "pending")}
        >
          Resume at first unreviewed
        </button>
        <span className="form-note">
          {members.filter((member) => member.decision === "pending").length}{" "}
          awaiting review · {sessionDecisions} decided this visit
        </span>
      </div>
      {sessionDecisions > 0 && (
        <div className="collection-session-summary" role="status">
          <strong>Session summary</strong>
          <span>
            {sessionDecisions} decision{sessionDecisions === 1 ? "" : "s"}{" "}
            recorded this visit;{" "}
            {members.filter((member) => member.decision === "pending").length}{" "}
            remain.
          </span>
          {members.some((member) => member.decision === "pending") && (
            <nav aria-label="Members still needing review">
              {members
                .filter((member) => member.decision === "pending")
                .slice(0, 8)
                .map((member) => (
                  <a href={`#collection-member-${member.id}`} key={member.id}>
                    {member.item.title}
                  </a>
                ))}
            </nav>
          )}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {archived && (
        <p className="collection-review-note" role="status">
          This collection is read-only until you restore it.
        </p>
      )}
      {isMovementCollection && (
        <p className="collection-review-note" role="status">
          This is the managed Movement Review inbox. Use Movement Review for
          queue actions, decisions, and retention.
        </p>
      )}
      <div className="collection-members-heading">
        <div>
          <span className="eyebrow">Canonical Library items</span>
          <h2 id="collection-items-title">Collection items</h2>
        </div>
        <span className="collection-member-count">
          {members.length} {members.length === 1 ? "item" : "items"}
        </span>
      </div>
      {!isMovementCollection && (
        <form className="collection-add" onSubmit={addSelected}>
          <label htmlFor="collection-item">Add a Library item</label>
          <input
            id="collection-item"
            className="collection-add-search"
            type="search"
            value={candidateQuery}
            placeholder="Search saved items"
            autoComplete="off"
            disabled={archived || busy !== null}
            onChange={(event) => setCandidateQuery(event.target.value)}
          />
          {candidateSearchBusy && (
            <span className="collection-search-status" role="status">
              Searching saved items…
            </span>
          )}
          {availableCandidates.length ? (
            <ul
              className="collection-candidate-list"
              aria-label="Saved items to add"
            >
              {availableCandidates.map((item) => (
                <li key={item.id}>
                  <label className="collection-candidate-option">
                    <input
                      type="checkbox"
                      checked={selectedItemIds.includes(item.id)}
                      disabled={archived || busy !== null}
                      onChange={(event) =>
                        setSelectedItemIds((current) =>
                          event.target.checked
                            ? [...current, item.id]
                            : current.filter((id) => id !== item.id),
                        )
                      }
                    />
                    <span>
                      <strong>{item.title}</strong>
                      <small>
                        {item.kind} · saved version {item.version}
                      </small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="collection-candidate-empty">
              {candidateQuery.trim()
                ? "No saved items match this search."
                : "All available saved items are already in this collection."}
            </p>
          )}
          <div>
            <button
              type="submit"
              className="button button-primary"
              disabled={archived || busy !== null || !selectedItemIds.length}
            >
              {selectedItemIds.length
                ? `Add selected (${selectedItemIds.length})`
                : "Add selected items"}
            </button>
          </div>
        </form>
      )}
      {!members.length ? (
        <div className="empty-note">
          <strong>No active items</strong>
          <span>
            {isMovementCollection
              ? "Open Movement Review to manage this inbox."
              : "Add a canonical Library item to begin the review."}
          </span>
        </div>
      ) : (
        <ol
          className="collection-member-list"
          aria-labelledby="collection-items-title"
        >
          {members.map((member, index) => {
            const stale =
              member.item.version !== member.itemVersion ||
              member.item.status !== member.itemStatus;
            const generatedMember = member.origin === "generated";
            return (
              <li
                className="collection-member"
                id={`collection-member-${member.id}`}
                key={member.id}
              >
                <div
                  className="collection-member-order"
                  aria-label={`Position ${index + 1}`}
                >
                  {index + 1}
                </div>
                <div className="collection-member-main">
                  <Link
                    href={`/library/${member.itemId}`}
                    className="collection-member-title"
                  >
                    {member.item.title}
                  </Link>
                  <p>
                    {member.item.kind} · saved version {member.itemVersion} ·{" "}
                    {member.decision}
                  </p>
                  {stale && (
                    <span className="collection-stale" role="status">
                      Library item changed; review the current source before
                      deciding.
                    </span>
                  )}
                </div>
                {!isMovementCollection && (
                  <div className="collection-member-controls">
                    <button
                      type="button"
                      className="icon-button"
                      disabled={
                        archived ||
                        busy !== null ||
                        generatedMember ||
                        index === 0
                      }
                      title={
                        generatedMember
                          ? "Priority rule controls generated order"
                          : undefined
                      }
                      onClick={() => void move(member.id, -1)}
                      aria-label={`Move ${member.item.title} up`}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      disabled={
                        archived ||
                        busy !== null ||
                        generatedMember ||
                        index === members.length - 1
                      }
                      title={
                        generatedMember
                          ? "Priority rule controls generated order"
                          : undefined
                      }
                      onClick={() => void move(member.id, 1)}
                      aria-label={`Move ${member.item.title} down`}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={archived || busy !== null || stale}
                      onClick={() =>
                        void decide(
                          member.id,
                          "accepted",
                          member.item.version,
                          member.version,
                        )
                      }
                      id={`collection-accept-${member.id}`}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={archived || busy !== null || stale}
                      onClick={() =>
                        void decide(
                          member.id,
                          "deferred",
                          member.item.version,
                          member.version,
                        )
                      }
                    >
                      Defer
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={archived || busy !== null || stale}
                      onClick={() =>
                        void decide(
                          member.id,
                          "dismissed",
                          member.item.version,
                          member.version,
                        )
                      }
                    >
                      Dismiss
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      disabled={archived || busy !== null || generatedMember}
                      title={
                        generatedMember
                          ? "Change the rule or Library properties to remove this item"
                          : undefined
                      }
                      onClick={() =>
                        void action("remove", {
                          itemId: member.itemId,
                          memberVersion: member.version,
                        })
                      }
                    >
                      Remove
                    </button>
                    {generatedMember && (
                      <span className="collection-member-origin">
                        Rule-controlled order
                      </span>
                    )}
                    {!generatedMember && (
                      <span className="collection-position-editor">
                        <label htmlFor={`collection-position-${member.id}`}>
                          Move to position
                        </label>
                        <input
                          id={`collection-position-${member.id}`}
                          type="number"
                          min={1}
                          max={members.length}
                          value={positionDrafts[member.id] ?? ""}
                          onChange={(event) =>
                            setPositionDrafts((current) => ({
                              ...current,
                              [member.id]: event.target.value,
                            }))
                          }
                        />
                        <button
                          type="button"
                          className="link-button"
                          disabled={!positionDrafts[member.id] || busy !== null}
                          onClick={() => void moveToPosition(member.id)}
                        >
                          Move
                        </button>
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {!isMovementCollection && generatedRule}
      <p className="collection-review-footnote">
        Decisions affect this collection only. They do not change the Library
        item, project, quest, or agent runs.
      </p>
    </section>
  );
}
