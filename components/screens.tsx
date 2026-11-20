"use client";

import { Avatar, CampIcon } from "./art";
import {
  agents,
  libraryItems,
  projects,
  quests,
  statusTone,
} from "../lib/fixtures";
import type { Agent, LibraryItem, Quest } from "../lib/fixtures";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import Link from "next/link";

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
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="screen-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        {description && <p className="screen-description">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function HideoutScreen({
  onRecord,
  onOpenWorkshop,
}: {
  onRecord: (kind: "quest" | "item", id: string) => void;
  onOpenWorkshop?: () => void;
}) {
  const router = useRouter();
  return (
    <>
      <ScreenHeading
        eyebrow="Home"
        title="Hideout"
        description="Pick up where you left off."
      />
      <section className="camp-actions" aria-label="Camp navigation">
        <button
          className="camp-button"
          type="button"
          onClick={() => router.push("/quests")}
        >
          <CampIcon name="quests" />
          <span>
            <strong>Quests</strong>
            <small>Projects & tasks</small>
          </span>
          <span className="chevron">›</span>
        </button>
        <button
          className="camp-button"
          type="button"
          onClick={() => router.push("/crew")}
        >
          <CampIcon name="crew" />
          <span>
            <strong>Crew</strong>
            <small>Recruit & assign</small>
          </span>
          <span className="chevron">›</span>
        </button>
        <button
          className="camp-button"
          type="button"
          onClick={() => router.push("/library")}
        >
          <CampIcon name="library" />
          <span>
            <strong>Library</strong>
            <small>Notes & saved links</small>
          </span>
          <span className="chevron">›</span>
        </button>
        <button className="camp-button" type="button" onClick={onOpenWorkshop}>
          <CampIcon name="workshop" />
          <span>
            <strong>Workshop</strong>
            <small>Tools & permissions</small>
          </span>
          <span className="chevron">›</span>
        </button>
      </section>
      <div className="home-grid">
        <div className="home-main">
          <section className="section-block" aria-labelledby="next-quest-title">
            <div className="section-title">
              <h2 id="next-quest-title">
                <CampIcon name="flag" /> Next quest
              </h2>
              <Link href="/quests">
                All quests <span>›</span>
              </Link>
            </div>
            <article className="next-quest-card">
              <div>
                <div className="eyebrow">MOMENTUM · CHAPTER 3</div>
                <h3>Design the Library review flow</h3>
                <p>15 minutes · Ready to start</p>
              </div>
              <button
                className="primary-button"
                onClick={() => onRecord("quest", "library-review")}
              >
                ▷ Resume
              </button>
            </article>
          </section>
          <section className="section-block" aria-labelledby="at-camp-title">
            <div className="section-title">
              <h2 id="at-camp-title">
                <CampIcon name="spark" /> At camp
              </h2>
              <span className="attention-pill">1 needs you</span>
            </div>
            <div className="activity-grid">
              <ActivityCard
                agent="scout"
                title="Scout is back"
                detail="Video tool comparison"
                status="Review"
                onOpen={() => onRecord("quest", "video-compare")}
              />
              <ActivityCard
                agent="patch"
                title="Patch is building"
                detail="Home prototype"
                onOpen={() => onRecord("quest", "home-prototype")}
                status="In progress"
              />
            </div>
          </section>
          <LibrarySuggestion
            onOpen={() => onRecord("item", "capture-patterns")}
          />
        </div>
        <aside className="home-rail">
          <CrewSummary />
          <JourneyCard />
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
  const [open, setOpen] = useState(false);
  const item = libraryItems.find((value) => value.id === "capture-patterns")!;
  return (
    <section className="library-suggestion">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <CampIcon name="library" />
        <strong>From the library</strong>
        <span className="suggestion-count">1 suggestion</span>
        <span className="chevron">{open ? "⌃" : "⌄"}</span>
      </button>
      {open && (
        <button type="button" onClick={onOpen} className="suggestion-detail">
          <span>{item.title}</span>
          <span>
            Open <span aria-hidden="true">›</span>
          </span>
        </button>
      )}
    </section>
  );
}
export function CrewSummary() {
  return (
    <section className="panel crew-summary">
      <div className="section-title">
        <h2>
          <CampIcon name="crew" /> Crew
        </h2>
        <Link href="/crew">
          Visit <span>›</span>
        </Link>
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
export function JourneyCard() {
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
        <Link href="/quests">
          See path <span>›</span>
        </Link>
      </div>
    </section>
  );
}

export function QuestsScreen({
  onOpenQuest,
}: {
  onOpenQuest?: (quest: Quest) => void;
}) {
  const [view, setView] = useState<"board" | "list">("board");
  const [projectId, setProjectId] = useState("");
  const project = projects.find((item) => item.id === projectId);
  const visibleQuests = project
    ? quests.filter((quest) => quest.project === project.name)
    : quests;
  return (
    <>
      <ScreenHeading
        eyebrow="Projects & tasks"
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
                        {q.estimate} <span>·</span> {q.owner}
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
                  {q.project} · {q.estimate}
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
}: {
  onSelectAgent?: (agent: Agent) => void;
}) {
  return (
    <>
      <ScreenHeading eyebrow="Companions" title="Crew camp" />
      <div className="crew-grid">
        {agents.map((agent) => (
          <button
            className="agent-card"
            type="button"
            key={agent.id}
            onClick={() => onSelectAgent?.(agent)}
          >
            <div className="agent-card-top">
              <Avatar agent={agent.id} size="lg" />
              <Status value={agent.status} />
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
              Demo profile · connector unavailable
            </span>
          </button>
        ))}
      </div>
      <section className="panel rules-panel">
        <h2>Camp rules</h2>
        <p>
          Fixture companions show the shape of future assignments. No provider
          is connected in this demo.
        </p>
      </section>
    </>
  );
}

export function LibraryScreen({
  onOpenItem,
  captures = [],
}: {
  onOpenItem?: (item: LibraryItem) => void;
  captures?: { id: string; text: string; context?: string }[];
}) {
  const [selectedTab, setTab] = useState<
    "Discover" | "Browse" | "Notes" | "Archived" | null
  >(null);
  const tab = selectedTab ?? (captures.length ? "Browse" : "Discover");
  const tabs = ["Discover", "Browse", "Notes", "Archived"] as const;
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
      document.getElementById(`library-tab-${tabs[next]}`)?.focus();
    }
  };
  const fixtureItems =
    tab === "Archived"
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
        ? captures.filter(
            (capture) => !/^https?:\/\//i.test(capture.text.trim()),
          )
        : [];
  return (
    <>
      <ScreenHeading
        eyebrow="Saved material"
        title="Library"
        description="Notes, links, and ideas kept within reach."
      />
      <div className="library-tabs" role="tablist" aria-label="Library views">
        {tabs.map((value) => (
          <button
            key={value}
            id={`library-tab-${value}`}
            className={tab === value ? "active" : ""}
            role="tab"
            tabIndex={tab === value ? 0 : -1}
            aria-selected={tab === value}
            aria-controls="library-panel"
            onKeyDown={onTabKeyDown}
            onClick={() => setTab(value)}
          >
            {value}
          </button>
        ))}
      </div>
      {tab === "Discover" && (
        <section
          className="discover-card"
          id="library-panel"
          role="tabpanel"
          aria-labelledby="library-tab-Discover"
        >
          <div>
            <span className="eyebrow">SUGGESTION</span>
            <h2>Capture patterns worth keeping</h2>
            <p>A small note can become a quest when you are ready.</p>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => onOpenItem?.(libraryItems[0])}
          >
            Read note
          </button>
        </section>
      )}
      {tab !== "Discover" && (
        <div
          className="library-grid"
          id="library-panel"
          role="tabpanel"
          aria-labelledby={`library-tab-${tab}`}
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
                  {item.kind} · {item.source}
                </span>
                <h2>{item.title}</h2>
                <p>{item.detail}</p>
                {item.project && (
                  <span className="item-project">{item.project}</span>
                )}
              </div>
            </button>
          ))}
          {sessionCaptures.map((capture) => (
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
                  detail: capture.context ?? "Raw capture",
                  status: "active",
                })
              }
            >
              <div className="library-art library-art-note">
                <CampIcon name="capture" />
              </div>
              <div className="library-card-body">
                <span className="item-kind">Captured this session</span>
                <h2>{capture.text}</h2>
                <p>{capture.context ?? "Raw capture"}</p>
              </div>
            </button>
          ))}
        </div>
      )}
      <div className="empty-note">
        <strong>Demo fixture library</strong>
        <span>Demo captures clear on reload.</span>
      </div>
    </>
  );
}

export function RecordContent({
  kind,
  id,
}: {
  kind: "quest" | "agent" | "item" | "project";
  id: string;
}) {
  if (kind === "project") {
    const project = projects.find((entry) => entry.id === id);
    if (!project) return <p>Project unavailable.</p>;
    return (
      <>
        <span className="eyebrow">Project · {project.status}</span>
        <h2>{project.name}</h2>
        <p>{project.description}</p>
        <h3>Quests</h3>
        <ul>
          {quests
            .filter((q) => q.project === project.name)
            .map((q) => (
              <li key={q.id}>
                {q.title} · {q.status}
              </li>
            ))}
        </ul>
      </>
    );
  }
  if (kind === "quest") {
    const q = quests.find((x) => x.id === id);
    if (!q) return <p className="muted">That demo quest is unavailable.</p>;
    return (
      <>
        <span className="eyebrow">{q.project}</span>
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
            <span className="eyebrow">COMPANION</span>
            <h2>{a.name}</h2>
            <p>{a.role}</p>
          </div>
        </div>
        <Status value={a.status} />
        <p>{a.purpose}</p>
        <h3>Gear</h3>
        <div className="tool-list">
          {a.tools.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
        <p className="tiny-note">Connector unavailable in this fixture.</p>
      </>
    );
  }
  const item = libraryItems.find((x) => x.id === id);
  if (!item) return <p>Item unavailable.</p>;
  return (
    <>
      <span className="eyebrow">
        {item.kind} · {item.source}
      </span>
      <h2>{item.title}</h2>
      <p>{item.detail}</p>
      {item.project && <span className="item-project">{item.project}</span>}
      <div className="demo-callout">Fixture data · available in this demo.</div>
    </>
  );
}

export function WorkshopContent() {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <>
      <span className="eyebrow">Tools & permissions</span>
      <p className="modal-lede">
        Choose a companion to inspect their requested tools.
      </p>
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
                  ? `${a.tools[0]} · ${a.tools[1]}`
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
