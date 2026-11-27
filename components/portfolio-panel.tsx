"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { requestId } from "./camp";
import { SuccessToast, useSuccessToast } from "./success-toast";
import {
  applyPortfolioBatchResult,
  buildPortfolioOperations,
  MAX_PORTFOLIO_BATCH_OPERATIONS,
  portfolioKey,
  portfolioOrderLabel,
  portfolioRowLabel,
  type PortfolioDraft,
  type PortfolioDrafts,
} from "../lib/portfolio-ui";
import { isTargetWindow } from "../lib/portfolio";
import type {
  PortfolioOrder,
  PortfolioQuest,
  PortfolioView,
} from "../lib/portfolio";
import type { PortfolioBatchResult } from "../lib/db/portfolio-batch";
import type { Project, QuestStatus } from "../lib/workspace";

type PortfolioRow = Project | PortfolioQuest;
type BatchRow = {
  kind: "project" | "quest";
  id: string;
  title: string;
};

type Conflict = BatchRow & { reason: string };

function batchRowHref({ kind, id }: BatchRow) {
  return kind === "project" ? "/quests/projects/" + id : "/quests/" + id;
}

const PORTFOLIO_RETRY_MESSAGE =
  "Could not reach the workspace. Your draft is still here. Retry Save selected; the same request will be replayed safely.";

export function PortfolioPanel() {
  const [portfolio, setPortfolio] = useState<PortfolioView | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState<number>();
  const [order, setOrder] = useState<PortfolioOrder>("priority");
  const [drafts, setDrafts] = useState<PortfolioDrafts>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [appliedRows, setAppliedRows] = useState<BatchRow[]>([]);
  const [message, setMessage] = useState("");
  const [success, showSuccess] = useSuccessToast();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const batchRequestId = useRef<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve()
      .then(async () => {
        if (controller.signal.aborted) return;
        const response = await fetch("/api/portfolio", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Portfolio unavailable.");
        const view = (await response.json()) as PortfolioView;
        if (!controller.signal.aborted) setPortfolio(view);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailedAttempt(loadAttempt);
      });
    return () => controller.abort();
  }, [loadAttempt]);

  if (!portfolio)
    return (
      <section
        className="workspace-panel portfolio-panel"
        aria-labelledby="portfolio-title"
      >
        <h2 id="portfolio-title">Portfolio planning</h2>
        <p className="workspace-notice" role="status">
          {failedAttempt === loadAttempt
            ? "Portfolio planning is unavailable. Your project and quest details are still available."
            : "Loading Portfolio…"}
        </p>
        {failedAttempt === loadAttempt && (
          <button
            className="secondary-button"
            type="button"
            onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          >
            Retry
          </button>
        )}
      </section>
    );

  const targetCount = selected.size;
  const operationCount = buildPortfolioOperations(
    portfolio,
    drafts,
    selected,
  ).length;
  const conflictKeys = new Set(
    conflicts.map((item) => portfolioKey(item.kind, item.id)),
  );
  const hasInvalidWindow = Object.entries(drafts).some(
    ([, draft]) => draft.targetWindow && !isTargetWindow(draft.targetWindow),
  );

  function setDraft(
    kind: "project" | "quest",
    row: PortfolioRow,
    draft: PortfolioDraft,
  ) {
    const key = portfolioKey(kind, row.id);
    setDrafts((current) => ({
      ...current,
      [key]: { ...current[key], ...draft },
    }));
    setSelected((current) => new Set(current).add(key));
    setConflicts((current) =>
      current.filter((item) => portfolioKey(item.kind, item.id) !== key),
    );
    setMessage("");
    setError("");
  }

  function setWindowField(
    kind: "project" | "quest",
    row: PortfolioRow,
    field: "start" | "end",
    value: string,
  ) {
    const key = portfolioKey(kind, row.id);
    const existing = drafts[key]?.targetWindow ?? {
      start: row.targetStartDate,
      end: row.targetEndDate,
    };
    setDraft(kind, row, {
      targetWindow: { ...existing, [field]: value || null },
    });
  }

  async function changeOrder(nextOrder: PortfolioOrder) {
    setOrder(nextOrder);
    setError("");
    try {
      const response = await fetch(`/api/portfolio?order=${nextOrder}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Could not refresh the portfolio.");
      setPortfolio((await response.json()) as PortfolioView);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not refresh the portfolio.",
      );
    }
  }

  async function saveSelected() {
    if (!portfolio || !operationCount || hasInvalidWindow || pending) return;
    const currentPortfolio = portfolio;
    const titles = new Map(
      currentPortfolio.projects.flatMap((project) => [
        [portfolioKey("project", project.id), project.name] as const,
        ...project.quests.map(
          (quest) => [portfolioKey("quest", quest.id), quest.title] as const,
        ),
      ]),
    );
    for (const quest of currentPortfolio.standaloneQuests) {
      titles.set(portfolioKey("quest", quest.id), quest.title);
    }
    function identify(row: Omit<BatchRow, "title">): BatchRow {
      const { kind, id } = row;
      return {
        kind,
        id,
        title:
          titles.get(portfolioKey(kind, id)) ??
          (kind === "project" ? "Project" : "Quest"),
      };
    }
    setPending(true);
    setError("");
    setMessage("");
    try {
      const currentRequestId = batchRequestId.current ?? requestId();
      batchRequestId.current = currentRequestId;
      const response = await fetch("/api/portfolio/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: currentRequestId,
          operations: buildPortfolioOperations(
            currentPortfolio,
            drafts,
            selected,
          ),
        }),
      });
      const body = (await response.json().catch(() => null)) as
        (PortfolioBatchResult & { error?: string }) | null;
      if (!body || (!response.ok && !body.outcome)) {
        throw new Error(body?.error ?? "Could not save portfolio changes.");
      }
      batchRequestId.current = null;
      const next = applyPortfolioBatchResult(
        currentPortfolio,
        drafts,
        selected,
        body,
      );
      setPortfolio(next.view);
      setDrafts(next.drafts);
      setSelected(next.selected);
      setConflicts(
        body.conflicts.map((item) => ({
          reason: item.reason,
          ...identify(item),
        })),
      );
      setAppliedRows(
        body.outcome === "partial" ? body.applied.map(identify) : [],
      );
      const saved = `${body.applied.length} change${body.applied.length === 1 ? "" : "s"} saved.`;
      if (body.outcome === "partial")
        setMessage(
          `${saved} Review ${body.conflicts.length} conflict${body.conflicts.length === 1 ? "" : "s"}.`,
        );
      else if (body.outcome === "conflict")
        setMessage("No changes were saved. Review the conflicts below.");
      else showSuccess(saved);
    } catch (failure) {
      const transportFailure =
        failure instanceof Error &&
        /failed to fetch|network|connection/i.test(failure.message);
      setError(
        transportFailure
          ? PORTFOLIO_RETRY_MESSAGE
          : failure instanceof Error
            ? failure.message
            : "Could not save portfolio changes.",
      );
    } finally {
      setPending(false);
    }
  }

  const empty =
    portfolio.projects.length === 0 && portfolio.standaloneQuests.length === 0;
  return (
    <section
      className="workspace-panel portfolio-panel"
      aria-labelledby="portfolio-title"
    >
      <SuccessToast message={success} />
      <div className="portfolio-heading">
        <div>
          <p className="eyebrow">Cross-project planning</p>
          <h2 id="portfolio-title">Portfolio planning</h2>
          <p className="workspace-subtitle">
            Compare priorities and target dates across projects. Choose your
            weekly order in Weekly.
          </p>
        </div>
        <label className="portfolio-order">
          Order
          <select
            value={order}
            onChange={(event) =>
              void changeOrder(event.target.value as PortfolioOrder)
            }
          >
            <option value="priority">{portfolioOrderLabel("priority")}</option>
            <option value="target_start">
              {portfolioOrderLabel("target_start")}
            </option>
            <option value="updated">{portfolioOrderLabel("updated")}</option>
          </select>
        </label>
      </div>
      {empty ? (
        <div className="portfolio-empty">
          <h3>No active planning records yet</h3>
          <p>Create a project or quest to see it here.</p>
        </div>
      ) : (
        <>
          <div className="portfolio-review-bar sticky-decision-bar">
            <p role="status" aria-live="polite">
              {message ||
                (targetCount
                  ? `${targetCount} selected · ${operationCount} ready to save`
                  : "Select a row after changing its planning fields.")}
            </p>
            <button
              className="primary-button"
              type="button"
              disabled={!operationCount || hasInvalidWindow || pending}
              onClick={() => void saveSelected()}
            >
              {pending
                ? "Saving…"
                : `Save selected (${Math.min(operationCount, MAX_PORTFOLIO_BATCH_OPERATIONS)})`}
            </button>
          </div>
          {hasInvalidWindow && (
            <p className="workspace-notice" role="alert">
              Target windows need valid calendar dates with the start on or
              before the end.
            </p>
          )}
          {error && (
            <p className="workspace-notice" role="alert">
              {error}
            </p>
          )}
          {appliedRows.length > 0 && (
            <div
              className="portfolio-batch-saved"
              aria-label="Saved in this batch"
            >
              <strong>Saved in this batch</strong>
              <ul>
                {appliedRows.map((row) => (
                  <li key={portfolioKey(row.kind, row.id)}>
                    <Link href={batchRowHref(row)}>{row.title}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {conflicts.length > 0 && (
            <div
              className="portfolio-conflicts"
              role="status"
              aria-live="polite"
            >
              <strong>Review these conflicts before saving again.</strong>
              <ul>
                {conflicts.map((conflict) => (
                  <li key={portfolioKey(conflict.kind, conflict.id)}>
                    <Link href={batchRowHref(conflict)}>{conflict.title}</Link>{" "}
                    {conflict.reason.replaceAll("_", " ")}.
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="portfolio-list">
            {portfolio.projects.map((project) => (
              <PortfolioProjectGroup
                key={project.id}
                project={project}
                drafts={drafts}
                selected={selected}
                conflictKeys={conflictKeys}
                onToggle={(kind, id) =>
                  toggleSelected(selected, setSelected, kind, id)
                }
                onDraft={setDraft}
                onWindowField={setWindowField}
              />
            ))}
            {portfolio.standaloneQuests.length > 0 && (
              <section
                className="portfolio-group"
                aria-labelledby="portfolio-standalone-title"
              >
                <h3 id="portfolio-standalone-title">Standalone quests</h3>
                {portfolio.standaloneQuests.map((quest) => (
                  <PortfolioRowView
                    key={quest.id}
                    kind="quest"
                    row={quest}
                    draft={drafts[portfolioKey("quest", quest.id)]}
                    selected={selected.has(portfolioKey("quest", quest.id))}
                    conflict={conflictKeys.has(portfolioKey("quest", quest.id))}
                    onToggle={() =>
                      toggleSelected(selected, setSelected, "quest", quest.id)
                    }
                    onDraft={setDraft}
                    onWindowField={setWindowField}
                  />
                ))}
              </section>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function toggleSelected(
  selected: ReadonlySet<string>,
  setSelected: (next: Set<string>) => void,
  kind: "project" | "quest",
  id: string,
) {
  const key = portfolioKey(kind, id);
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  setSelected(next);
}

function PortfolioProjectGroup({
  project,
  drafts,
  selected,
  conflictKeys,
  onToggle,
  onDraft,
  onWindowField,
}: {
  project: Project & { quests: PortfolioQuest[] };
  drafts: PortfolioDrafts;
  selected: ReadonlySet<string>;
  conflictKeys: ReadonlySet<string>;
  onToggle: (kind: "project" | "quest", id: string) => void;
  onDraft: (
    kind: "project" | "quest",
    row: PortfolioRow,
    draft: PortfolioDraft,
  ) => void;
  onWindowField: (
    kind: "project" | "quest",
    row: PortfolioRow,
    field: "start" | "end",
    value: string,
  ) => void;
}) {
  const projectKey = portfolioKey("project", project.id);
  return (
    <section
      className="portfolio-group"
      aria-labelledby={`portfolio-project-${project.id}`}
    >
      <div className="portfolio-group-heading">
        <h3 id={`portfolio-project-${project.id}`}>
          <Link href={`/quests/projects/${project.id}`}>{project.name}</Link>
        </h3>
        <span>
          {project.quests.length} quest{project.quests.length === 1 ? "" : "s"}
        </span>
      </div>
      <PortfolioRowView
        kind="project"
        row={project}
        draft={drafts[projectKey]}
        selected={selected.has(projectKey)}
        conflict={conflictKeys.has(projectKey)}
        onToggle={() => onToggle("project", project.id)}
        onDraft={onDraft}
        onWindowField={onWindowField}
      />
      {project.quests.map((quest) => {
        const key = portfolioKey("quest", quest.id);
        return (
          <PortfolioRowView
            key={quest.id}
            kind="quest"
            row={quest}
            draft={drafts[key]}
            selected={selected.has(key)}
            conflict={conflictKeys.has(key)}
            onToggle={() => onToggle("quest", quest.id)}
            onDraft={onDraft}
            onWindowField={onWindowField}
          />
        );
      })}
    </section>
  );
}

type PortfolioRowViewProps = {
  draft?: PortfolioDraft;
  selected: boolean;
  conflict?: boolean;
  onToggle: () => void;
  onDraft: (
    kind: "project" | "quest",
    row: PortfolioRow,
    draft: PortfolioDraft,
  ) => void;
  onWindowField: (
    kind: "project" | "quest",
    row: PortfolioRow,
    field: "start" | "end",
    value: string,
  ) => void;
} & (
  { kind: "project"; row: Project } | { kind: "quest"; row: PortfolioQuest }
);

function PortfolioRowView({
  kind,
  row,
  draft,
  selected,
  conflict,
  onToggle,
  onDraft,
  onWindowField,
}: PortfolioRowViewProps) {
  const quest = kind === "quest" ? row : null;
  const href =
    kind === "project" ? `/quests/projects/${row.id}` : `/quests/${row.id}`;
  const title = portfolioRowLabel(kind, row);
  const window = draft?.targetWindow ?? {
    start: row.targetStartDate,
    end: row.targetEndDate,
  };
  return (
    <article
      className={`portfolio-row${conflict ? " portfolio-row-conflict" : ""}`}
    >
      <label className="portfolio-check">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          aria-label={`Select ${title}`}
        />
        <span className="sr-only">Select {title}</span>
      </label>
      <div className="portfolio-row-main">
        <Link className="portfolio-row-title" href={href}>
          {title}
        </Link>
        {conflict && (
          <span className="portfolio-row-conflict-note">Needs review</span>
        )}
        <span className="portfolio-row-meta">
          {kind === "project"
            ? `Project · ${row.state}`
            : `${quest?.status.replaceAll("_", " ") ?? "Quest"}${quest?.blocked ? " · blocked" : ""}`}
          {quest?.activeRun
            ? ` · ${quest.activeRun.status.replaceAll("_", " ")}`
            : ""}
          {` · v${row.version}`}
        </span>
      </div>
      <label>
        Priority
        <select
          value={draft?.priority ?? row.priority}
          onChange={(event) =>
            onDraft(kind, row, {
              priority: Number(event.target.value) as Project["priority"],
            })
          }
          aria-label={`${title} priority`}
        >
          <option value="0">None</option>
          <option value="1">Low</option>
          <option value="2">Medium</option>
          <option value="3">High</option>
          <option value="4">Urgent</option>
        </select>
      </label>
      {quest && (
        <label>
          Status
          <select
            value={draft?.status ?? quest.status}
            onChange={(event) =>
              onDraft(kind, row, { status: event.target.value as QuestStatus })
            }
            aria-label={`${title} status`}
          >
            <option value="ready">Ready</option>
            <option value="in_progress">In progress</option>
            <option value="review">Review</option>
            <option value="done">Done</option>
          </select>
        </label>
      )}
      <label>
        Target start
        <input
          type="date"
          value={window.start ?? ""}
          onChange={(event) =>
            onWindowField(kind, row, "start", event.target.value)
          }
          aria-label={`${title} target start`}
        />
      </label>
      <label>
        Target end
        <input
          type="date"
          value={window.end ?? ""}
          onChange={(event) =>
            onWindowField(kind, row, "end", event.target.value)
          }
          aria-label={`${title} target end`}
        />
      </label>
    </article>
  );
}
