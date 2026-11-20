"use client";

import { useState } from "react";
import { useCamp } from "./camp";
import { useFixtureData } from "./fixture-data";
import type { Scenario } from "../lib/gallery-scenarios";

export type ApprovalDecision = "Approved" | "Denied";
type ApprovalProps = {
  decision: ApprovalDecision | null;
  onDecision: (decision: ApprovalDecision) => void;
};

function ApprovalExample({ decision, onDecision }: ApprovalProps) {
  const [open, setOpen] = useState(false);
  return (
    <section className="example-panel" aria-label="Permission request">
      <span className="eyebrow">Simulated tool request</span>
      <h2>Publish a comparison note</h2>
      <p role="status">Approval status · {decision ?? "Awaiting approval"}</p>
      <button
        className="secondary-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Review request
      </button>
      {open && (
        <div className="example-detail">
          <dl>
            <dt>Proposed action</dt>
            <dd>
              Publish the draft “Video tool comparison” to a shared notebook.
            </dd>
            <dt>Target</dt>
            <dd>Home lab / Shared research notes</dd>
            <dt>Required approval</dt>
            <dd>One external write using Royal Seal.</dd>
          </dl>
          <div className="example-actions">
            <button
              className="primary-button"
              disabled={!!decision}
              onClick={() => onDecision("Approved")}
            >
              Approve example
            </button>
            <button
              className="secondary-button"
              disabled={!!decision}
              onClick={() => onDecision("Denied")}
            >
              Deny example
            </button>
          </div>
          <p className="tiny-note">
            This decision applies to the example only. Nothing is published.
          </p>
        </div>
      )}
    </section>
  );
}

function OutputExample({
  accepted,
  onAccept,
}: {
  accepted: boolean;
  onAccept: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { quests } = useFixtureData();
  const quest = quests.find((q) => q.id === "video-compare")!;
  return (
    <section className="example-panel" aria-label="Output review">
      <span className="eyebrow">Simulated run output</span>
      <h2>{quest.title}</h2>
      <p>Run status · Completed</p>
      <p role="status">
        Quest status · {quest.status} ·{" "}
        {accepted ? "Output accepted" : "Awaiting review"}
      </p>
      <button
        className="secondary-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Inspect output
      </button>
      {open && (
        <div className="example-detail">
          <h3>Comparison draft</h3>
          <p>
            The walkthrough covers server setup. The interface reference shows
            the controls. Keep both sources alongside the comparison.
          </p>
          <button
            className="primary-button"
            disabled={accepted}
            onClick={onAccept}
          >
            Accept example output
          </button>
        </div>
      )}
    </section>
  );
}

function FailedExample() {
  const [retried, setRetried] = useState(false);
  return (
    <section className="example-panel" aria-label="Attempt history">
      <span className="eyebrow">Simulated research run</span>
      <h2>Attempt history</h2>
      <ol className="attempt-list">
        <li>
          <strong>Attempt 1 · Failed</strong>
          <p>The source timed out before the comparison could be drafted.</p>
        </li>
        {retried && (
          <li>
            <strong>Attempt 2 · Queued</strong>
            <p>Example retry of attempt 1.</p>
          </li>
        )}
      </ol>
      <button
        className="secondary-button"
        disabled={retried}
        onClick={() => setRetried(true)}
      >
        Retry example attempt
      </button>
      <p role="status" className="tiny-note">
        {retried
          ? "Second example attempt queued. No runner is connected."
          : "No runner is connected."}
      </p>
    </section>
  );
}

export function RunExample({
  slug,
  decision,
  onDecision,
  accepted,
  onAccept,
}: ApprovalProps & {
  slug: Scenario["slug"];
  accepted: boolean;
  onAccept: () => void;
}) {
  const { openWorkshop } = useCamp();
  switch (slug) {
    case "attention":
    case "approval":
      return <ApprovalExample decision={decision} onDecision={onDecision} />;
    case "review":
      return <OutputExample accepted={accepted} onAccept={onAccept} />;
    case "failed":
      return <FailedExample />;
    case "blocked":
      return (
        <section className="example-panel" aria-label="Blocked run">
          <span className="eyebrow">Simulated research run</span>
          <h2>Web research is blocked</h2>
          <p>Run status · Blocked</p>
          <p>Scout needs Field Glass to read web sources for the comparison.</p>
          <button className="secondary-button" onClick={openWorkshop}>
            Inspect missing capability
          </button>
        </section>
      );
    default:
      return null;
  }
}
