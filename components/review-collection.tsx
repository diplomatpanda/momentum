"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type {
  ReviewCollectionActionResult,
  ReviewCollectionCandidate,
  ReviewCollectionDecision,
  ReviewCollectionView,
} from "../lib/collections";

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
  const [view, setView] = useState<ReviewCollectionView>(initial);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [candidateQuery, setCandidateQuery] = useState("");
  const [candidateCatalog, setCandidateCatalog] = useState(candidates);
  const [candidateSearchBusy, setCandidateSearchBusy] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sessionDecisions, setSessionDecisions] = useState(0);
  const [positionDrafts, setPositionDrafts] = useState<Record<string, string>>(
    {},
  );
  const members = activeMembers(view);
  const archived = view.status === "archived";
  const isMovementCollection = view.managed === "movement";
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

  async function action(
    actionName:
      "add" | "reorder" | "decision" | "remove" | "archive" | "restore",
    details: Record<string, unknown> = {},
    collectionVersion = view.version,
  ): Promise<ReviewCollectionView | null> {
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
      const next = result.collection;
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

  return (
    <section className="collection-review" aria-labelledby="collection-title">
      <div className="collection-review-header">
        <div>
          <span className="eyebrow">
            {isMovementCollection
              ? "Movement Review inbox"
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
                      disabled={archived || busy !== null || index === 0}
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
                        index === members.length - 1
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
                      disabled={archived || busy !== null}
                      onClick={() =>
                        void action("remove", {
                          itemId: member.itemId,
                          memberVersion: member.version,
                        })
                      }
                    >
                      Remove
                    </button>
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
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <p className="collection-review-footnote">
        Decisions affect this collection only. They do not change the Library
        item, project, quest, or agent runs.
      </p>
    </section>
  );
}
