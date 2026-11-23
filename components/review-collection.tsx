"use client";

import Link from "next/link";
import { useState } from "react";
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
  const [view, setView] = useState(initial);
  const [selectedItemId, setSelectedItemId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const members = activeMembers(view);
  const archived = view.status === "archived";

  async function action(
    actionName:
      "add" | "reorder" | "decision" | "remove" | "archive" | "restore",
    details: Record<string, unknown> = {},
  ) {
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
          collectionVersion: view.version,
          ...details,
        }),
      });
      const result = (await response.json()) as
        ReviewCollectionActionResult | { error?: string };
      if (!response.ok || !("collection" in result))
        throw new Error(
          "error" in result ? result.error : "Collection update failed.",
        );
      setView(result.collection);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Collection update failed.",
      );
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
    await action("decision", {
      itemId: member.itemId,
      itemVersion,
      memberVersion,
      decision,
    });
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

  async function addSelected(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = candidates.find((item) => item.id === selectedItemId);
    if (!candidate) return;
    await action("add", {
      itemId: candidate.id,
      itemVersion: candidate.version,
      position: members.length + 1,
    });
    setSelectedItemId("");
  }

  return (
    <section className="collection-review" aria-labelledby="collection-title">
      <div className="collection-review-header">
        <div>
          <span className="eyebrow">Manual review collection</span>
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
          <button
            type="button"
            className="secondary-button"
            disabled={busy !== null}
            onClick={() => void action(archived ? "restore" : "archive")}
          >
            {archived ? "Restore collection" : "Archive collection"}
          </button>
        </div>
      </div>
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
      <form className="collection-add" onSubmit={addSelected}>
        <label htmlFor="collection-item">Add a Library item</label>
        <div>
          <select
            id="collection-item"
            value={selectedItemId}
            disabled={archived || busy !== null}
            onChange={(event) => setSelectedItemId(event.target.value)}
          >
            <option value="">Choose a saved item</option>
            {candidates
              .filter(
                (item) => !members.some((member) => member.itemId === item.id),
              )
              .map((item) => (
                <option value={item.id} key={item.id}>
                  {item.title}
                </option>
              ))}
          </select>
          <button
            type="submit"
            className="button button-primary"
            disabled={archived || busy !== null || !selectedItemId}
          >
            Add item
          </button>
        </div>
      </form>
      {!members.length ? (
        <div className="empty-note">
          <strong>No active items</strong>
          <span>Add a canonical Library item to begin the review.</span>
        </div>
      ) : (
        <ol className="collection-member-list" aria-label="Collection items">
          {members.map((member, index) => {
            const stale =
              member.item.version !== member.itemVersion ||
              member.item.status !== member.itemStatus;
            return (
              <li className="collection-member" key={member.id}>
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
                      archived || busy !== null || index === members.length - 1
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
                </div>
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
