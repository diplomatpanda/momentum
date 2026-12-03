"use client";

import { Avatar, CampIcon } from "./art";
import { statusTone } from "../lib/fixtures";
import type { Agent, LibraryItem, Quest } from "../lib/fixtures";
import type { Capture } from "./camp";
import { useFixtureData } from "./fixture-data";
import { CampNavigation } from "./camp-navigation";
import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  ClipboardCheck,
  Trash2,
  Library as LibraryIcon,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { readableLibraryExcerpt } from "../lib/library-text";
import type { LibraryCard } from "../lib/library-cards";
import { LinkifiedText } from "./linkified-text";

function Status({ value }: { value: string }) {
  return (
    <span className={`status-pill status-${statusTone[value] ?? "purple"}`}>
      <span className="status-dot" />
      {value}
    </span>
  );
}

export function ScreenHeading({
  eyebrow,
  title,
  titleId,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  titleId?: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="screen-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1 id={titleId}>{title}</h1>
        {description && <p className="screen-description">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function HideoutScreen({
  onRecord,
  onNavigate,
  onCapture,
  onEmptyProject,
  onAttention,
}: {
  onRecord: (kind: "quest" | "item", id: string) => void;
  onNavigate?: (screen: "quests" | "crew" | "library") => void;
  onCapture?: () => void;
  onEmptyProject?: () => void;
  onAttention?: (item: import("../lib/gallery-data").FixtureAttention) => void;
}) {
  const data = useFixtureData();
  const nextQuest = data.quests[0];
  const [showAllAttention, setShowAllAttention] = useState(false);
  const attention = showAllAttention
    ? data.attention
    : data.attention.slice(0, 3);
  const needsAttention = data.attention.filter((item) =>
    ["approval", "review", "blocked"].includes(item.priority),
  ).length;
  return (
    <>
      <ScreenHeading
        eyebrow="Sample camp"
        title="Hideout"
        description="Pick up where you left off."
      />
      <CampNavigation onNavigate={onNavigate} />
      <div className="home-grid">
        <div className="home-main">
          <section className="section-block" aria-labelledby="next-quest-title">
            <div className="section-title">
              <h2 id="next-quest-title">
                <CampIcon name="flag" /> Next quest
              </h2>
              {onNavigate ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => onNavigate("quests")}
                >
                  All quests <span>â€º</span>
                </button>
              ) : (
                <Link href="/tasks">
                  All quests <span>â€º</span>
                </Link>
              )}
            </div>
            {nextQuest ? (
              <article className="next-quest-card">
                <div>
                  <div className="eyebrow">{nextQuest.project}</div>
                  <h3>{nextQuest.title}</h3>
                  <p>
                    {nextQuest.estimate} Â· {nextQuest.status}
                  </p>
                </div>
                <button
                  className="primary-button"
                  onClick={() => onRecord("quest", nextQuest.id)}
                >
                  â–· Resume
                </button>
              </article>
            ) : (
              <article className="next-quest-card empty-state">
                <div>
                  <div className="eyebrow">EMPTY CAMP</div>
                  <h3>No previous session yet</h3>
                  <p>Capture an idea or create a project to begin.</p>
                </div>
                <div className="dialog-actions">
                  {onCapture && (
                    <button className="primary-button" onClick={onCapture}>
                      ï¼‹ Capture
                    </button>
                  )}
                  {onEmptyProject && (
                    <button
                      className="secondary-button"
                      onClick={onEmptyProject}
                    >
                      {data.projects.length
                        ? "Resume example project"
                        : "Create example project"}
                    </button>
                  )}
                </div>
              </article>
            )}
          </section>
          <section className="section-block" aria-labelledby="at-camp-title">
            <div className="section-title">
              <h2 id="at-camp-title">
                <CampIcon name="spark" /> At camp
              </h2>
              <span className="attention-pill">
                {needsAttention
                  ? `${needsAttention} ${needsAttention === 1 ? "needs" : "need"} you`
                  : "All clear"}
              </span>
            </div>
            {attention.length ? (
              <div className="activity-grid">
                {attention.map((item) => (
                  <ActivityCard
                    key={item.id}
                    agent={item.agent}
                    title={item.title}
                    detail={item.detail}
                    status={item.status}
                    onOpen={() => {
                      if (item.action === "quest" || item.action === "item")
                        onRecord(item.action, item.id);
                      else onAttention?.(item);
                    }}
                  />
                ))}
              </div>
            ) : (
              <div className="empty-note">
                <strong>No attention items</strong>
                <span>There is nothing waiting for review.</span>
              </div>
            )}
            {data.attention.length > 3 && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => setShowAllAttention((value) => !value)}
              >
                {showAllAttention ? "Show less" : "Show all attention"}
              </button>
            )}
          </section>
          {data.libraryItems.length > 0 && (
            <LibrarySuggestion
              onOpen={() => onRecord("item", "capture-patterns")}
            />
          )}
        </div>
        <aside className="home-rail">
          <CrewSummary onNavigate={onNavigate} />
          {data.quests.length > 0 && <JourneyCard onNavigate={onNavigate} />}
        </aside>
      </div>
    </>
  );
}

function ActivityCard({
  agent,
  title,
  detail,
  status,
  onOpen,
}: {
  agent: string;
  title: string;
  detail: string;
  status: string;
  onOpen?: () => void;
}) {
  const body = (
    <>
      <div className="activity-top">
        <Avatar agent={agent} size="md" />
        <div>
          <h3>{title}</h3>
          <p>{detail}</p>
        </div>
      </div>
      <Status value={status} />
    </>
  );
  return onOpen ? (
    <button className="activity-card" type="button" onClick={onOpen}>
      {body}
    </button>
  ) : (
    <article className="activity-card">{body}</article>
  );
}

function LibrarySuggestion({ onOpen }: { onOpen: () => void }) {
  const { libraryItems } = useFixtureData();
  const [open, setOpen] = useState(false);
  const item = libraryItems.find((value) => value.id === "capture-patterns");
  if (!item) return null;
  return (
    <section className="library-suggestion">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <CampIcon name="library" />
        <strong>From the library</strong>
        <span className="suggestion-count">Sample suggestion</span>
        <span className="chevron">{open ? "âŒƒ" : "âŒ„"}</span>
      </button>
      {open && (
        <button type="button" onClick={onOpen} className="suggestion-detail">
          <span>{item.title}</span>
          <span>
            Open <span aria-hidden="true">â€º</span>
          </span>
        </button>
      )}
    </section>
  );
}
export function CrewSummary({
  onNavigate,
}: { onNavigate?: (screen: "quests" | "crew" | "library") => void } = {}) {
  const { agents } = useFixtureData();
  return (
    <section className="panel crew-summary">
      <div className="section-title">
        <h2>
          <CampIcon name="crew" /> Crew
        </h2>
        {onNavigate ? (
          <button
            type="button"
            className="link-button"
            onClick={() => onNavigate("crew")}
          >
            Visit <span>â€º</span>
          </button>
        ) : (
          <Link href="/crew">
            Visit <span>â€º</span>
          </Link>
        )}
      </div>
      {agents.map((a) => (
        <div className="crew-row" key={a.id}>
          <Avatar agent={a.id} size="sm" />
          <div>
            <strong>{a.name}</strong>
            <span>{a.status}</span>
          </div>
          <Status
            value={
              a.id === "scout" ? "Review" : a.id === "patch" ? "Away" : "Ready"
            }
          />
        </div>
      ))}
    </section>
  );
}
export function JourneyCard({
  onNavigate,
}: { onNavigate?: (screen: "quests" | "crew" | "library") => void } = {}) {
  return (
    <section className="panel journey-card">
      <div className="journey-heading">
        <h2>
          <CampIcon name="journey" /> Journey
        </h2>
        <span className="journey-count">2 / 4</span>
      </div>
      <p>Momentum app</p>
      <div className="journey-bars">
        <span />
        <span />
        <span className="current" />
        <span />
      </div>
      <div className="journey-footer">
        <span>Two milestones cleared</span>
        {onNavigate ? (
          <button
            type="button"
            className="link-button"
            onClick={() => onNavigate("quests")}
          >
            See path <span>â€º</span>
          </button>
        ) : (
          <Link href="/tasks">
            See path <span>â€º</span>
          </Link>
        )}
      </div>
    </section>
  );
}

export function QuestsScreen({
  onOpenQuest,
  onCapture,
}: {
  onOpenQuest?: (quest: Quest) => void;
  onCapture?: () => void;
}) {
  const data = useFixtureData();
  const { projects, quests } = data;
  const [view, setView] = useState<"board" | "list">("board");
  const [projectId, setProjectId] = useState("");
  const project = projects.find((item) => item.id === projectId);
  const visibleQuests = project
    ? quests.filter((quest) => quest.project === project.name)
    : quests;
  return (
    <>
      <ScreenHeading
        eyebrow="Sample projects & tasks"
        title="Quest board"
        action={
          <div className="view-toggle" role="group" aria-label="Quest view">
            <button
              type="button"
              className={view === "board" ? "active" : ""}
              aria-pressed={view === "board"}
              onClick={() => setView("board")}
            >
              Board
            </button>
            <button
              type="button"
              className={view === "list" ? "active" : ""}
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
            >
              List
            </button>
          </div>
        }
      />
      <div className="project-strip">
        <label>
          <span className="eyebrow">Project</span>
          <select
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {project && <Status value={project.status} />}
      </div>
      {!visibleQuests.length && (
        <div className="empty-note">
          <strong>No quests yet</strong>
          <span>No previous session yet.</span>
          {onCapture && (
            <button className="secondary-button" onClick={onCapture}>
              Capture a task idea
            </button>
          )}
        </div>
      )}
      {view === "board" ? (
        <div className="quest-board" aria-label="Quest board">
          {(["Ready", "In progress", "Review", "Done"] as QuestStatus[]).map(
            (status) => (
              <section className="quest-lane" key={status}>
                <div className="lane-heading">
                  <h2>{status}</h2>
                  <span>
                    {visibleQuests.filter((q) => q.status === status).length}
                  </span>
                </div>
                {visibleQuests
                  .filter((q) => q.status === status)
                  .map((q) => (
                    <button
                      className="quest-card"
                      type="button"
                      key={q.id}
                      onClick={() => onOpenQuest?.(q)}
                    >
                      <span className="quest-project">{q.project}</span>
                      <strong>{q.title}</strong>
                      <span className="quest-meta">
                        {q.estimate} <span>Â·</span> {q.owner}
                      </span>
                    </button>
                  ))}
              </section>
            ),
          )}
        </div>
      ) : (
        <div className="quest-list" aria-label="Quest list">
          {visibleQuests.map((q) => (
            <button
              className="quest-list-row"
              type="button"
              key={q.id}
              onClick={() => onOpenQuest?.(q)}
            >
              <span>
                <strong>{q.title}</strong>
                <small>
                  {q.project} Â· {q.estimate}
                </small>
              </span>
              <Status value={q.status} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function CrewScreen({
  onSelectAgent,
  disconnected = false,
}: {
  onSelectAgent?: (agent: Agent) => void;
  disconnected?: boolean;
}) {
  const { agents } = useFixtureData();
  return (
    <>
      <ScreenHeading eyebrow="Sample companions" title="Crew camp" />
      <div className="crew-grid">
        {!agents.length && (
          <div className="empty-note">
            <strong>No companions recruited</strong>
            <span>Enable a companion in a later milestone.</span>
          </div>
        )}
        {agents.map((agent) => (
          <button
            className="agent-card"
            type="button"
            key={agent.id}
            onClick={() => onSelectAgent?.(agent)}
          >
            <div className="agent-card-top">
              <Avatar agent={agent.id} size="lg" />
              <Status value={disconnected ? "Disconnected" : agent.status} />
            </div>
            <h2>{agent.name}</h2>
            <p>{agent.role}</p>
            <span className="agent-purpose">{agent.purpose}</span>
            <div className="agent-tools">
              {agent.tools.map((tool) => (
                <span key={tool}>{tool}</span>
              ))}
            </div>
            <span className="agent-availability">
              {disconnected
                ? "Example profile"
                : "Demo profile Â· connector unavailable"}
            </span>
          </button>
        ))}
      </div>
      <section className="panel rules-panel">
        <h2>Camp rules</h2>
        <p>
          {disconnected
            ? "Companion tools are disconnected."
            : "Fixture companions show the shape of future assignments. No provider is connected in this demo."}
        </p>
      </section>
    </>
  );
}

export type LibraryTab =
  "Discover" | "Browse" | "Notes" | "Review" | "Archived" | "People";

const libraryTabIcons: Partial<Record<LibraryTab, LucideIcon>> = {
  Discover: LibraryIcon,
  Browse: LibraryIcon,
  Notes: LibraryIcon,
  Review: ClipboardCheck,
};

export function libraryTabHref(tab: LibraryTab) {
  if (tab === "Browse") return "/library";
  if (tab === "Archived") return "/settings/archive";
  if (tab === "Review") return "/library?view=review";
  return `/library?view=${tab.toLowerCase()}`;
}

function librarySourceDomain(source?: string) {
  if (!source) return "";
  try {
    return new URL(source).hostname;
  } catch {
    return "";
  }
}

export function LibraryScreen({
  onOpenItem,
  onOpenLibraryCard,
  onCapture,
  captures = [],
  cards = [],
  cardsTotal,
  capturesLoading = false,
  capturesError = null,
  onRetry,
  cardsLoading = false,
  cardsError = null,
  cardsLoadingMore = false,
  cardsLoadMoreError = null,
  cardsHasMore = false,
  onLoadMore,
  archived = [],
  savedTab,
  realOnly = false,
  discoverContent,
  reviewContent,
  peopleContent,
  libraryFilterControls,
  libraryActions,
  onRestoreLibraryCard,
  onDeleteLibraryCard,
  cardActionPending = false,
}: {
  onOpenItem?: (item: LibraryItem) => void;
  onOpenLibraryCard?: (item: LibraryCard) => void;
  onCapture?: () => void;
  captures?: Capture[];
  cards?: LibraryCard[];
  cardsTotal?: number;
  archived?: Capture[];
  savedTab?: LibraryTab;
  discoverContent?: ReactNode;
  reviewContent?: ReactNode;
  peopleContent?: ReactNode;
  libraryFilterControls?: ReactNode;
  libraryActions?: ReactNode;
  onRestoreLibraryCard?: (card: LibraryCard) => void;
  onDeleteLibraryCard?: (card: LibraryCard, opener: HTMLButtonElement) => void;
  cardActionPending?: boolean;
  capturesLoading?: boolean;
  capturesError?: string | null;
  onRetry?: () => void;
  cardsLoading?: boolean;
  cardsError?: string | null;
  cardsLoadingMore?: boolean;
  cardsLoadMoreError?: string | null;
  cardsHasMore?: boolean;
  onLoadMore?: () => void;
  realOnly?: boolean;
}) {
  const data = useFixtureData();
  const { libraryItems } = data;
  const [now] = useState(() => Date.now());
  const [selectedTab, setTab] = useState<LibraryTab | null>(null);
  const tab =
    savedTab ?? selectedTab ?? (captures.length ? "Browse" : "Discover");
  const tabs: LibraryTab[] = realOnly
    ? ["Browse", "Review"]
    : ["Discover", "Browse", "Notes", "Archived"];
  const directView = realOnly || !tabs.includes(tab);
  const panelAttributes = directView
    ? { role: "region" as const, "aria-label": tab }
    : { role: "tabpanel" as const, "aria-labelledby": `library-tab-${tab}` };
  const tabLabel = (value: LibraryTab) =>
    realOnly && value === "Review" ? "Review items" : value;
  const tabControlContent = (value: LibraryTab) => {
    if (!realOnly) return tabLabel(value);
    const Icon = libraryTabIcons[value];
    if (!Icon) return tabLabel(value);
    return (
      <>
        <Icon size={20} aria-hidden="true" focusable="false" />
        <span className="library-toolbar-tooltip" aria-hidden="true">
          {tabLabel(value)}
        </span>
      </>
    );
  };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = tabs.indexOf(tab);
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : -1;
    if (next >= 0) {
      event.preventDefault();
      setTab(tabs[next]);
      window.requestAnimationFrame(() =>
        document.getElementById(`library-tab-${tabs[next]}`)?.focus(),
      );
    }
  };
  const fixtureItems = realOnly
    ? []
    : tab === "Archived"
      ? libraryItems.filter((item) => item.status === "archived")
      : tab === "Notes"
        ? libraryItems.filter(
            (item) => item.kind === "Note" && item.status === "active",
          )
        : libraryItems.filter((item) => item.status === "active");
  const sessionCaptures =
    tab === "Browse"
      ? captures
      : tab === "Notes"
        ? captures.filter((capture) =>
            capture.kind
              ? capture.kind === "Note"
              : !/^https?:\/\//i.test(capture.text.trim()),
          )
        : tab === "Review"
          ? captures.filter((capture) => capture.kind === "Review")
          : tab === "Archived"
            ? archived
            : [];
  const showingCards =
    realOnly && tab !== "People" && tab !== "Discover" && tab !== "Review";
  const tabList =
    realOnly && tab === "Archived" ? null : directView ? (
      <nav className="library-toolbar-views" aria-label="Library views">
        {tabs.map((value) => (
          <Link
            key={value}
            href={libraryTabHref(value)}
            className={realOnly ? "library-toolbar-control" : undefined}
            aria-label={realOnly ? tabLabel(value) : undefined}
            aria-current={tab === value ? "page" : undefined}
          >
            {tabControlContent(value)}
          </Link>
        ))}
      </nav>
    ) : (
      <div className="library-tabs" role="tablist" aria-label="Library views">
        {tabs.map((value) => (
          <button
            key={value}
            id={`library-tab-${value}`}
            role="tab"
            tabIndex={tab === value ? 0 : -1}
            aria-selected={tab === value}
            aria-controls="library-panel"
            aria-label={realOnly ? tabLabel(value) : undefined}
            className={
              realOnly
                ? `library-toolbar-control${tab === value ? " active" : ""}`
                : tab === value
                  ? "active"
                  : ""
            }
            onKeyDown={onTabKeyDown}
            onClick={() => setTab(value)}
          >
            {tabControlContent(value)}
          </button>
        ))}
      </div>
    );
  return (
    <>
      {realOnly ? (
        tab === "Archived" ? (
          <>
            <Link className="link-button" href="/settings">
              Back to Settings
            </Link>
            <h1>Archive</h1>
          </>
        ) : (
          <h1 className="sr-only" data-library-workspace>
            Library
          </h1>
        )
      ) : (
        <ScreenHeading
          eyebrow="Saved material"
          title="Library"
          description="Notes, links, and ideas kept within reach."
        />
      )}
      {realOnly ? (
        <div
          className="library-toolbar"
          role="group"
          aria-label="Library toolbar"
        >
          {tabList}
          {libraryActions}
        </div>
      ) : (
        tabList
      )}
      {libraryFilterControls}
      {showingCards && !cardsLoading && !cardsError && (
        <p className="library-result-count" role="status">
          {cardsTotal !== undefined
            ? `${cardsTotal} saved item${cardsTotal === 1 ? "" : "s"}`
            : cards.length === 0
              ? "No matching saved items"
              : `${cards.length}${cardsHasMore ? "+" : ""} saved item${cards.length === 1 ? "" : "s"} shown`}
        </p>
      )}
      {(capturesLoading || cardsLoading) && (
        <p className="form-note" role="status">
          Loading your Libraryâ€¦
        </p>
      )}
      {(capturesError || cardsError) && !capturesLoading && !cardsLoading && (
        <div className="demo-callout" role="alert">
          <strong>Your Library is unavailable.</strong>
          <span>{cardsError ?? capturesError}</span>
          {onRetry && (
            <button className="secondary-button" onClick={onRetry}>
              Retry Library load
            </button>
          )}
        </div>
      )}
      {tab === "Discover" && !fixtureItems[0] && (
        <div id="library-panel" {...panelAttributes}>
          {discoverContent ?? "No suggestions yet."}
        </div>
      )}
      {tab === "Discover" && fixtureItems[0] && (
        <section
          className="discover-card"
          id="library-panel"
          {...panelAttributes}
        >
          <div>
            <span className="eyebrow">SUGGESTION</span>
            <h2>{fixtureItems[0].title}</h2>
            <p>
              {fixtureItems[0].previewUnavailable
                ? `Preview unavailable. The original source is still saved: ${fixtureItems[0].source}`
                : fixtureItems[0].detail}
            </p>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => onOpenItem?.(fixtureItems[0])}
          >
            {fixtureItems[0].kind === "Note" ? "Read note" : "Open saved item"}
          </button>
        </section>
      )}
      {tab === "People" && (
        <div id="library-panel" {...panelAttributes}>
          {peopleContent}
        </div>
      )}
      {tab === "Review" && realOnly && (
        <div id="library-panel" {...panelAttributes}>
          {reviewContent}
        </div>
      )}
      {tab !== "Discover" &&
        tab !== "People" &&
        !(realOnly && tab === "Review") && (
          <div
            className={
              realOnly
                ? "library-grid saved-library-grid library-grid-preview"
                : "library-grid library-grid-compact"
            }
            id="library-panel"
            {...panelAttributes}
          >
            {fixtureItems.map((item) => (
              <button
                className="library-card"
                type="button"
                key={item.id}
                onClick={() => onOpenItem?.(item)}
              >
                <div
                  className={`library-art library-art-${item.kind.toLowerCase()}`}
                >
                  <CampIcon
                    name={
                      item.kind === "Note"
                        ? "library"
                        : item.kind === "Video"
                          ? "journey"
                          : "spark"
                    }
                  />
                </div>
                <div className="library-card-body">
                  <span className="item-kind">
                    {item.kind} Â· {item.source}
                  </span>
                  <h2>{item.title}</h2>
                  <p>{readableLibraryExcerpt(item.detail, 360)}</p>
                  {item.project && (
                    <span className="item-project">{item.project}</span>
                  )}
                </div>
              </button>
            ))}
            {sessionCaptures.map((capture) => {
              const card = (
                <div className="library-art library-art-note">
                  <CampIcon name="capture" />
                </div>
              );
              const body = (
                <>
                  {card}
                  <div className="library-card-body">
                    <span className="item-kind">
                      {realOnly
                        ? capture.kind === "Link"
                          ? "Saved link"
                          : capture.kind === "Review"
                            ? "Review item"
                            : "Saved note"
                        : "Demo capture"}
                    </span>
                    <h2>{capture.title ?? capture.text}</h2>
                    <p>
                      {readableLibraryExcerpt(
                        realOnly ? capture.text.trim() : "Raw capture",
                        360,
                      )}
                    </p>
                  </div>
                </>
              );
              return realOnly ? (
                <Link
                  className="library-card"
                  href={`/library/${encodeURIComponent(capture.id)}`}
                  key={capture.id}
                >
                  {body}
                </Link>
              ) : (
                <button
                  className="library-card"
                  type="button"
                  key={capture.id}
                  onClick={() =>
                    onOpenItem?.({
                      id: capture.id,
                      title: capture.text,
                      kind: /^https?:\/\//i.test(capture.text.trim())
                        ? "Link"
                        : "Note",
                      source: "Captured this session",
                      detail: "Raw capture",
                      status: "active",
                    })
                  }
                >
                  {body}
                </button>
              );
            })}
            {showingCards &&
              cards.map((card) => {
                const domain = librarySourceDomain(card.source);
                const excerpt =
                  card.searchSnippet ??
                  readableLibraryExcerpt(card.excerpt, 360);
                const hasExcerpt =
                  excerpt && excerpt !== card.title && excerpt !== card.source;
                const titleOnly =
                  card.kind === "Note" &&
                  card.status !== "archived" &&
                  !hasExcerpt &&
                  !card.tags.length;
                return (
                  <article
                    className="library-card-row"
                    key={card.id}
                    data-library-card-container-id={card.id}
                  >
                    <div
                      className={`library-card library-card-compact${titleOnly ? " library-card-title-only" : ""}`}
                    >
                      <div className="library-card-body">
                        <span className="item-kind">
                          {card.kind === "Review"
                            ? "Review item"
                            : `Saved ${card.kind.toLowerCase()}`}
                          {domain && !card.title.includes(domain)
                            ? ` · ${domain}`
                            : ""}
                        </span>
                        <h2>
                          <Link
                            className="library-card-title-link"
                            href={`/library/${encodeURIComponent(card.id)}`}
                            data-library-card-id={card.id}
                            onClick={() => onOpenLibraryCard?.(card)}
                          >
                            {card.title}
                          </Link>
                        </h2>
                        {hasExcerpt && (
                          <p>
                            <LinkifiedText text={excerpt} />
                          </p>
                        )}
                        {card.status === "archived" && (
                          <time
                            className="item-kind"
                            dateTime={card.archivedAt ?? card.updatedAt}
                          >
                            Archived{" "}
                            {new Date(
                              card.archivedAt ?? card.updatedAt,
                            ).toLocaleDateString()}
                          </time>
                        )}
                        {card.kind === "Review" && (
                          <>
                            <span className="item-kind">
                              Age{" "}
                              {Math.max(
                                0,
                                Math.floor(
                                  (now - Date.parse(card.updatedAt)) / 86400000,
                                ),
                              )}{" "}
                              days
                            </span>
                            <span className="item-kind">
                              Decision: {card.reviewDecision ?? "not recorded"}
                            </span>
                          </>
                        )}
                        {card.tags.length > 0 && (
                          <div
                            className="tag-chips"
                            role="group"
                            aria-label="Tags"
                          >
                            {card.tags.map((tag) => (
                              <span className="tag-chip" key={tag}>
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                    {card.kind === "Note" &&
                      card.status === "active" &&
                      card.version !== undefined &&
                      onDeleteLibraryCard && (
                        <button
                          className="icon-button library-delete-card"
                          type="button"
                          aria-label={`Delete ${card.title}`}
                          disabled={cardActionPending}
                          onClick={(event) =>
                            onDeleteLibraryCard(card, event.currentTarget)
                          }
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      )}
                    {card.status === "archived" &&
                      card.version !== undefined &&
                      onRestoreLibraryCard && (
                        <button
                          className="secondary-button library-restore-row"
                          type="button"
                          aria-label={`Restore ${card.title}`}
                          disabled={cardActionPending}
                          onClick={() => onRestoreLibraryCard(card)}
                        >
                          Restore
                        </button>
                      )}
                  </article>
                );
              })}
          </div>
        )}
      {showingCards && cardsLoadMoreError && (
        <div className="demo-callout" role="alert">
          <span>{cardsLoadMoreError}</span>
          {onLoadMore && (
            <button className="secondary-button" onClick={onLoadMore}>
              Retry loading more
            </button>
          )}
        </div>
      )}
      {showingCards && cardsHasMore && !cardsLoadMoreError && onLoadMore && (
        <button
          type="button"
          className="secondary-button library-load-more"
          onClick={onLoadMore}
          disabled={cardsLoadingMore}
        >
          {cardsLoadingMore ? "Loading moreâ€¦" : "Load more"}
        </button>
      )}
      {!capturesLoading &&
        !capturesError &&
        !cardsLoading &&
        !cardsError &&
        tab !== "People" &&
        tab !== "Review" &&
        tab !== "Discover" &&
        (!realOnly || (!sessionCaptures.length && !cards.length)) && (
          <div className="empty-note">
            <strong>
              {fixtureItems.length || sessionCaptures.length
                ? realOnly
                  ? "Saved Library"
                  : "Demo fixture library"
                : tab === "Notes" && captures.length
                  ? "No saved notes"
                  : tab === "Archived"
                    ? "Archive is empty"
                    : "Library is empty"}
            </strong>
            <span>
              {fixtureItems.length || sessionCaptures.length
                ? realOnly
                  ? "Saved on this private network."
                  : "Demo captures clear on reload."
                : tab === "Archived"
                  ? "Archived notes and links appear here."
                  : "Capture a note or save a link to see it here."}
            </span>
            {tab !== "Archived" &&
              !capturesLoading &&
              (realOnly
                ? !captures.length
                : !libraryItems.length && !captures.length) &&
              onCapture && (
                <button className="secondary-button" onClick={onCapture}>
                  Capture a note or link
                </button>
              )}
          </div>
        )}
    </>
  );
}

export function RecordContent({
  kind,
  disconnected = false,
  id,
}: {
  disconnected?: boolean;
  kind: "quest" | "agent" | "item" | "project";
  id: string;
}) {
  const data = useFixtureData();
  const { projects, quests, agents, libraryItems } = data;
  if (kind === "project") {
    const project = projects.find((entry) => entry.id === id);
    if (!project) return <p>Project unavailable.</p>;
    return (
      <>
        <span className="eyebrow">Sample project Â· {project.status}</span>
        <h2>{project.name}</h2>
        <p>{project.description}</p>
        <h3>Quests</h3>
        {quests.filter((q) => q.project === project.name).length === 0 ? (
          <p className="muted">No previous session yet.</p>
        ) : (
          <ul>
            {quests
              .filter((q) => q.project === project.name)
              .map((q) => (
                <li key={q.id}>
                  {q.title} Â· {q.status}
                </li>
              ))}
          </ul>
        )}
      </>
    );
  }
  if (kind === "quest") {
    const q = quests.find((x) => x.id === id);
    if (!q) return <p className="muted">That demo quest is unavailable.</p>;
    return (
      <>
        <span className="eyebrow">Sample quest Â· {q.project}</span>
        <h2>{q.title}</h2>
        <p>{q.description}</p>
        <div className="record-meta">
          <Status value={q.status} />
          <span>{q.estimate}</span>
          <span>Owner {q.owner}</span>
        </div>
      </>
    );
  }
  if (kind === "agent") {
    const a = agents.find((x) => x.id === id);
    if (!a) return <p>Companion unavailable.</p>;
    return (
      <>
        <div className="record-agent">
          <Avatar agent={a.id} size="lg" />
          <div>
            <span className="eyebrow">Sample companion</span>
            <h2>{a.name}</h2>
            <p>{a.role}</p>
          </div>
        </div>
        <Status value={disconnected ? "Disconnected" : a.status} />
        <p>{a.purpose}</p>
        <h3>Gear</h3>
        <div className="tool-list">
          {a.tools.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
        {!disconnected && (
          <p className="tiny-note">Connector unavailable in this fixture.</p>
        )}
      </>
    );
  }
  const item = libraryItems.find((x) => x.id === id);
  if (!item) return <p>Item unavailable.</p>;
  return (
    <>
      <span className="eyebrow">
        {item.kind} Â· {item.source}
      </span>
      <h2>{item.title}</h2>
      <p>{item.detail}</p>
      {item.previewUnavailable && (
        <p>Preview unavailable. The original source is still saved.</p>
      )}
      {item.project && <span className="item-project">{item.project}</span>}
      <div className="demo-callout">
        Fixture data Â· available in this demo.
      </div>
    </>
  );
}

export function WorkshopContent({
  blockedTool,
}: { blockedTool?: string } = {}) {
  const data = useFixtureData();
  const { agents } = data;
  const blocked = blockedTool ?? data.blockedTool;
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <>
      <span className="eyebrow">Tools & permissions</span>
      <p className="modal-lede">
        Choose a companion to inspect their requested tools.
      </p>
      {blocked && (
        <div className="panel" role="alert">
          <strong>{blocked} unavailable</strong>
          <p className="muted">
            This demo run is blocked because the selected connector cannot
            provide this capability.
          </p>
        </div>
      )}
      <div className="workshop-list">
        {agents.map((a) => (
          <button
            className="workshop-row"
            type="button"
            key={a.id}
            aria-expanded={selected === a.id}
            onClick={() => setSelected(selected === a.id ? null : a.id)}
          >
            <Avatar agent={a.id} size="sm" />
            <div>
              <strong>{a.name}</strong>
              <span>
                {selected === a.id
                  ? `${a.tools[0]} Â· ${a.tools[1]}`
                  : `Inspect example gear`}
              </span>
            </div>
            <Status value="Disconnected" />
          </button>
        ))}
      </div>
      <p className="tiny-note">
        Requested tools are illustrative. No provider is connected.
      </p>
    </>
  );
}

export type QuestStatus = Quest["status"];
