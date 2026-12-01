"use client";

import Link from "next/link";
import { useState } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";
import type {
  OfflineMutationAction,
  OfflineWorkspaceRecord,
} from "../lib/offline-workspace-client";
import styles from "./offline-workspace.module.css";

type Mutate = (
  kind: string,
  id: string,
  action: OfflineMutationAction | "convert" | "start",
  baseVersion: number,
  changes?: unknown,
  base?: unknown,
  dependencies?: string[],
) => Promise<void>;

type Props = { records: OfflineWorkspaceRecord[]; mutate: Mutate };
type Json = Record<string, unknown>;

function data(record: OfflineWorkspaceRecord | undefined): Json {
  return record?.payload && typeof record.payload === "object"
    ? (record.payload as Json)
    : {};
}

function stringValue(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function numberValue(value: unknown, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function arrayValue(value: unknown): Json[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Json =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
      )
    : [];
}

function mondayId() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const date = new Date(value("year"), value("month") - 1, value("day"));
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function workflowKind(record: OfflineWorkspaceRecord) {
  return stringValue(data(record).workflowKind);
}

function workflowPayload(record: OfflineWorkspaceRecord | undefined) {
  const payload = data(record).payload;
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Json)
    : {};
}

function PlanningDraft({
  kind,
  title,
  records,
  mutate,
}: {
  kind: "weekly-closeout" | "work-session" | "handoff";
  title: string;
  records: OfflineWorkspaceRecord[];
  mutate: Mutate;
}) {
  const existing = records.find(
    (record) =>
      record.kind === "product_workflow" && workflowKind(record) === kind,
  );
  const saved = workflowPayload(existing);
  const [status, setStatus] = useState(
    stringValue(data(existing).status, "draft"),
  );
  const [message, setMessage] = useState("");
  const [decisions, setDecisions] = useState<Json>(
    saved.decisions && typeof saved.decisions === "object"
      ? (saved.decisions as Json)
      : {},
  );
  const [minutes, setMinutes] = useState(numberValue(saved.minutes, 25));
  const [taskIds, setTaskIds] = useState(
    Array.isArray(saved.taskIds)
      ? saved.taskIds.filter((id): id is string => typeof id === "string")
      : [],
  );
  const [projectId, setProjectId] = useState(stringValue(saved.projectId));
  const [pendingDecisions, setPendingDecisions] = useState(
    stringValue(saved.pendingDecisions),
  );

  async function save(payload: Json, nextStatus = "reviewed") {
    setStatus(nextStatus);
    setMessage("");
    const changes = { workflowKind: kind, payload, status: nextStatus };
    if (existing) {
      await mutate(
        "product_workflow",
        existing.id,
        "update",
        existing.version,
        changes,
        existing.payload,
      );
    } else {
      await mutate(
        "product_workflow",
        createBrowserRequestId(),
        "create",
        0,
        changes,
        {},
      );
    }
    setMessage("Draft queued for sync.");
  }

  if (kind === "weekly-closeout") {
    const weekStart = stringValue(
      saved.weekStart ?? saved.week_start,
      mondayId(),
    );
    const week = records.find(
      (record) => record.kind === "weekly_week" && record.id === weekStart,
    );
    const items = arrayValue(data(week).items);
    return (
      <section
        className={styles.panel}
        aria-labelledby="offline-closeout-title"
      >
        <h3 id="offline-closeout-title">{title}</h3>
        <p className={styles.subtle}>
          Every cached item gets an explicit keep, carry, or drop decision.
        </p>
        <div className={styles.tree}>
          {items.map((item) => {
            const id = stringValue(item.id);
            const label = stringValue(item.title, id);
            return (
              <label className={styles.treeRow} key={id}>
                <strong>{label}</strong>
                <select
                  aria-label={`Decision for ${label}`}
                  value={stringValue(decisions[id], "keep")}
                  onChange={(event) =>
                    setDecisions({ ...decisions, [id]: event.target.value })
                  }
                >
                  <option value="keep">Keep noted</option>
                  <option value="carry">Carry forward</option>
                  <option value="drop">Intentionally drop</option>
                </select>
              </label>
            );
          })}
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            onClick={() => void save({ weekStart, decisions })}
          >
            Save closeout
          </button>
          {message && <span role="status">{message}</span>}
        </div>
        <p className={styles.meta}>Current draft status: {status}</p>
      </section>
    );
  }

  if (kind === "work-session") {
    const tasks = records.filter(
      (record) =>
        record.kind === "quest" &&
        stringValue(record.status, stringValue(data(record).status)) !==
          "archived",
    );
    return (
      <section className={styles.panel} aria-labelledby="offline-session-title">
        <h3 id="offline-session-title">{title}</h3>
        <p className={styles.subtle}>
          Choose cached work and save where the focused session starts or stops.
        </p>
        <div
          className={styles.actions}
          role="group"
          aria-label="Session length"
        >
          {[10, 25, 50].map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={minutes === value}
              onClick={() => setMinutes(value)}
            >
              {value} min
            </button>
          ))}
        </div>
        <div className={styles.tree}>
          {tasks.map((record) => {
            const item = data(record);
            const label = stringValue(item.title, record.id);
            const checked = taskIds.includes(record.id);
            return (
              <label className={styles.treeRow} key={record.id}>
                <span>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setTaskIds(
                        checked
                          ? taskIds.filter((id) => id !== record.id)
                          : [...taskIds, record.id],
                      )
                    }
                  />{" "}
                  <strong>{label}</strong>
                </span>
                <span className={styles.meta}>
                  {stringValue(item.projectName, "No project")} · v
                  {record.version}
                </span>
              </label>
            );
          })}
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            onClick={() =>
              void save(
                { minutes, taskIds, startedAt: new Date().toISOString() },
                "active",
              )
            }
          >
            Start session
          </button>
          <button
            type="button"
            onClick={() =>
              void save(
                {
                  minutes,
                  taskIds,
                  startedAt: stringValue(
                    saved.startedAt,
                    new Date().toISOString(),
                  ),
                  stoppedAt: new Date().toISOString(),
                },
                "stopped",
              )
            }
          >
            Save where I stopped
          </button>
          {message && <span role="status">{message}</span>}
        </div>
        <p className={styles.meta}>Current draft status: {status}</p>
      </section>
    );
  }

  const projects = records.filter(
    (record) => record.kind === "project" && record.status !== "archived",
  );
  const project = projects.find((record) => record.id === projectId);
  const projectData = data(project);
  return (
    <section className={styles.panel} aria-labelledby="offline-handoff-title">
      <h3 id="offline-handoff-title">{title}</h3>
      <p className={styles.subtle}>
        Build a handoff from the project facts cached on this device.
      </p>
      <div className={styles.form}>
        <label>
          Project
          <select
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">Choose a project…</option>
            {projects.map((record) => (
              <option key={record.id} value={record.id}>
                {stringValue(data(record).name, record.id)}
              </option>
            ))}
          </select>
        </label>
        {project && (
          <div className={styles.notice}>
            <strong>{stringValue(projectData.name, project.id)}</strong>
            <p>{stringValue(projectData.description, "No goal cached.")}</p>
            <p>
              <strong>Next:</strong>{" "}
              {stringValue(projectData.nextAction, "None recorded")}
            </p>
          </div>
        )}
        <label>
          Pending decisions
          <textarea
            value={pendingDecisions}
            onChange={(event) => setPendingDecisions(event.target.value)}
            placeholder="What should a returning collaborator decide?"
          />
        </label>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            disabled={!project}
            onClick={() =>
              project &&
              void save(
                {
                  projectId,
                  goal: stringValue(projectData.description),
                  currentState: stringValue(projectData.state),
                  nextAction: stringValue(projectData.nextAction),
                  pendingDecisions,
                  sources: [],
                  packet: [
                    stringValue(projectData.name, project.id),
                    stringValue(projectData.description),
                    `Current state: ${stringValue(projectData.state)}`,
                    `Next action: ${stringValue(projectData.nextAction)}`,
                  ]
                    .filter(Boolean)
                    .join("\n\n"),
                },
                "reviewed",
              )
            }
          >
            Save handoff packet
          </button>
          {message && <span role="status">{message}</span>}
        </div>
      </div>
    </section>
  );
}

export function OfflinePlanning({ records, mutate }: Props) {
  const [tab, setTab] = useState<"week" | "closeout" | "session" | "handoff">(
    "week",
  );
  const week =
    records.find(
      (record) => record.kind === "weekly_week" && record.id === mondayId(),
    ) ?? records.find((record) => record.kind === "weekly_week");
  const items = arrayValue(data(week).items);
  const nodes = new Map(records.map((record) => [record.id, record] as const));

  async function reorder(next: Json[]) {
    if (!week) return;
    await mutate(
      "weekly_week",
      week.id,
      "reorder",
      week.version,
      { items: next },
      week.payload,
    );
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    void reorder(next);
  }

  return (
    <section className={styles.main} aria-labelledby="offline-planning-title">
      <div className={styles.panel}>
        <div className={styles.toolbar}>
          <div>
            <h2 id="offline-planning-title">Planning</h2>
            <p className={styles.subtle}>
              Edit cached weekly order and save closeout, session, and handoff
              drafts.
            </p>
          </div>
          <div
            className={styles.actions}
            role="tablist"
            aria-label="Planning tools"
          >
            {(["week", "closeout", "session", "handoff"] as const).map(
              (value) => (
                <button
                  type="button"
                  key={value}
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => setTab(value)}
                >
                  {value === "week"
                    ? "This Week"
                    : value === "closeout"
                      ? "Closeout"
                      : value === "session"
                        ? "Work session"
                        : "Handoff"}
                </button>
              ),
            )}
          </div>
        </div>
      </div>
      {tab === "week" ? (
        <section className={styles.panel}>
          <h3>Cached weekly order</h3>
          {week ? (
            <div className={styles.tree}>
              {items.map((item, index) => {
                const record = nodes.get(stringValue(item.id));
                const title = stringValue(
                  data(record).title,
                  stringValue(item.id),
                );
                return (
                  <div
                    className={styles.treeRow}
                    key={`${stringValue(item.id)}:${index}`}
                  >
                    <strong>{title}</strong>
                    <span className={styles.meta}>
                      {stringValue(item.kind, "task")} · position {index + 1}
                    </span>
                    <div className={styles.rowActions}>
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                        aria-label={`Move ${title} earlier`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={index === items.length - 1}
                        onClick={() => move(index, 1)}
                        aria-label={`Move ${title} later`}
                      >
                        ↓
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className={styles.empty}>
              No weekly projection is cached on this device.
            </p>
          )}
          <div className={styles.notice}>
            <strong>No automatic dates are created offline.</strong>
            <p>
              Reconnect before confirming recurrence, templates, or external
              changes.
            </p>
          </div>
        </section>
      ) : (
        <PlanningDraft
          key={tab}
          kind={
            tab === "closeout"
              ? "weekly-closeout"
              : tab === "session"
                ? "work-session"
                : "handoff"
          }
          title={
            tab === "closeout"
              ? "Weekly closeout"
              : tab === "session"
                ? "Focused work session"
                : "Project handoff"
          }
          records={records}
          mutate={mutate}
        />
      )}
      <p className={styles.meta}>
        Connected workflow pages remain available when online:{" "}
        <Link href="/weekly-closeout">closeout</Link>,{" "}
        <Link href="/work-session">work session</Link>, and{" "}
        <Link href="/handoff">handoff</Link>.
      </p>
    </section>
  );
}

type CollectionMember = Json & {
  id: string;
  itemId: string;
  position: number;
  itemVersion: number;
  memberStatus: string;
};

function membersFor(record: OfflineWorkspaceRecord): CollectionMember[] {
  return arrayValue(data(record).members)
    .map((member) => ({
      ...member,
      id: stringValue(member.id),
      itemId: stringValue(member.itemId),
      position: numberValue(member.position),
      itemVersion: numberValue(member.itemVersion, 1),
      memberStatus: stringValue(member.memberStatus, "active"),
    }))
    .filter((member) => member.id && member.itemId)
    .sort((left, right) => left.position - right.position);
}

export function OfflineCollections({ records, mutate }: Props) {
  const collections = records.filter(
    (record) => record.kind === "review_collection",
  );
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const selected =
    collections.find((record) => record.id === selectedId) ?? collections[0];
  const members = selected ? membersFor(selected) : [];
  const memberRows = new Map(
    records
      .filter((record) => record.kind === "review_collection_member")
      .map((record) => [record.id, record] as const),
  );
  const library = records.filter(
    (record) =>
      record.kind === "library" &&
      stringValue(record.status, stringValue(data(record).status, "active")) ===
        "active" &&
      stringValue(data(record).kind) !== "Review",
  );
  const active = members.filter((member) => member.memberStatus === "active");
  const activeIds = new Set(active.map((member) => member.itemId));
  const candidates = library.filter((record) => !activeIds.has(record.id));

  async function change(
    action: "archive" | "restore" | "reorder" | "add" | "remove",
    changes: Json = {},
  ) {
    if (!selected) return;
    await mutate(
      "review_collection",
      selected.id,
      action,
      selected.version,
      changes,
      selected.payload,
    );
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (!selected || target < 0 || target >= active.length) return;
    const next = [...active];
    [next[index], next[target]] = [next[target], next[index]];
    void change("reorder", {
      orderedItemIds: next.map((member) => member.itemId),
    });
  }

  return (
    <section
      className={styles.main}
      aria-labelledby="offline-collections-title"
    >
      <section className={styles.panel}>
        <div className={styles.toolbar}>
          <div>
            <h2 id="offline-collections-title">Collections</h2>
            <p className={styles.subtle}>
              Manage cached membership with versioned offline intents.
            </p>
          </div>
          <div className={styles.formGrid}>
            <input
              aria-label="New collection name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Collection name"
            />
            <button
              type="button"
              disabled={!name.trim()}
              onClick={() => {
                void mutate(
                  "review_collection",
                  createBrowserRequestId(),
                  "create",
                  0,
                  { name: name.trim() },
                  {},
                );
                setName("");
              }}
            >
              Queue collection
            </button>
          </div>
        </div>
        {collections.length > 0 && (
          <label className={styles.form}>
            Collection
            <select
              value={selected?.id ?? ""}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {collections.map((record) => (
                <option key={record.id} value={record.id}>
                  {stringValue(data(record).name, record.id)}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>
      {!selected ? (
        <p className={styles.empty}>No replicated collections are available.</p>
      ) : (
        <>
          <section className={styles.panel}>
            <div className={styles.toolbar}>
              <div>
                <h3>{stringValue(data(selected).name, selected.id)}</h3>
                <p className={styles.meta}>
                  v{selected.version} · {stringValue(selected.status, "active")}{" "}
                  · {active.length} active items
                </p>
              </div>
              <div className={styles.rowActions}>
                {selected.status === "archived" ? (
                  <button type="button" onClick={() => void change("restore")}>
                    Restore collection
                  </button>
                ) : (
                  <button type="button" onClick={() => void change("archive")}>
                    Archive collection
                  </button>
                )}
              </div>
            </div>
            <div className={styles.tree}>
              {active.map((member, index) => {
                const item = records.find(
                  (record) =>
                    record.id === member.itemId && record.kind === "library",
                );
                const memberRecord = memberRows.get(member.id);
                const memberVersion =
                  memberRecord?.version ?? numberValue(member.version, 1);
                const title = stringValue(data(item).title, member.itemId);
                return (
                  <div className={styles.treeRow} key={member.id}>
                    <strong>{title}</strong>
                    <span className={styles.meta}>
                      item v{member.itemVersion} · membership v{memberVersion}
                    </span>
                    <div className={styles.rowActions}>
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                        aria-label={`Move ${title} earlier`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={index === active.length - 1}
                        onClick={() => move(index, 1)}
                        aria-label={`Move ${title} later`}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void change("remove", {
                            itemId: member.itemId,
                            itemVersion: member.itemVersion,
                            memberVersion,
                          })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
              {!active.length && (
                <p className={styles.empty}>No active members are cached.</p>
              )}
            </div>
          </section>
          <section className={styles.panel}>
            <h3>Matching Library items</h3>
            <p className={styles.subtle}>
              Add active cached notes and links. Existing removed members can be
              restored here.
            </p>
            <div className={styles.tree}>
              {candidates.map((item) => {
                const removed = members.find(
                  (member) =>
                    member.itemId === item.id &&
                    member.memberStatus !== "active",
                );
                const itemData = data(item);
                const title = stringValue(itemData.title, item.id);
                const memberRecord = removed
                  ? memberRows.get(removed.id)
                  : undefined;
                const memberVersion =
                  memberRecord?.version ?? numberValue(removed?.version, 1);
                return (
                  <div className={styles.treeRow} key={item.id}>
                    <strong>{title}</strong>
                    <span className={styles.meta}>
                      {stringValue(itemData.kind, "Library")} · item v
                      {item.version}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void change("add", {
                          itemId: item.id,
                          itemVersion: item.version,
                          memberVersion,
                        })
                      }
                    >
                      {removed ? "Restore member" : "Add to collection"}
                    </button>
                  </div>
                );
              })}
              {!candidates.length && (
                <p className={styles.empty}>
                  No other matching Library items are cached.
                </p>
              )}
            </div>
          </section>
        </>
      )}
    </section>
  );
}
