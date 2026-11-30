"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";
import {
  getOfflineWorkspaceClient,
  type OfflineMutationAction,
  type OfflineOutboxEntry,
  type OfflineWorkspaceRecord,
  type OfflineWorkspaceState,
} from "../lib/offline-workspace-client";
import { listOfflineSnapshots } from "../lib/offline-snapshots";
import type { StoredOfflineSnapshot } from "../lib/offline-snapshot-contract";
import { listCaptureOutbox, type CaptureOutboxRecord } from "../lib/capture-outbox";
import {
  listWorkspaceCaptureOutbox,
  type WorkspaceCaptureRecord,
} from "../lib/workspace-capture-outbox";
import { listTaskOutbox, type TaskOutboxRecord } from "../lib/task-outbox";
import styles from "./offline-workspace.module.css";

type View =
  | "today"
  | "tasks"
  | "weekly"
  | "scratch"
  | "library"
  | "search"
  | "people"
  | "collections"
  | "prompts"
  | "history"
  | "crew"
  | "planning"
  | "device";
type NodeKind = "area" | "project" | "quest" | "task";
type LocalNode = {
  id: string;
  kind: NodeKind;
  title: string;
  notes: string;
  parentId: string | null;
  archived: boolean;
  weekly: boolean;
  order: number;
  status: string;
  version: number;
  updatedAt: string;
  optimistic?: boolean;
  base?: unknown;
};
type QueueRow = { id: string; kind: string; title: string; status: string; error?: string; source: "mutation" | "capture" | "workspace" | "task" };

const NAV: Array<[View, string, string]> = [
  ["today", "Hideout", "Week at a glance"],
  ["tasks", "Tasks", "Areas and work"],
  ["weekly", "Weekly", "Saved order"],
  ["scratch", "Scratch", "Quick captures"],
  ["library", "Library", "Saved notes"],
  ["search", "Search", "Local records"],
  ["people", "People", "Read-only when offline"],
  ["collections", "Collections", "Saved lists"],
  ["prompts", "Prompts", "Templates"],
  ["history", "History", "Activity"],
  ["crew", "Crew", "Read-only profiles"],
  ["planning", "Planning", "Recurrence tools"],
  ["device", "Device", "Sync and conflicts"],
];

const UNSUPPORTED: Record<Exclude<View, "today" | "tasks" | "weekly" | "scratch" | "library" | "search" | "history" | "device">, string> = {
  people: "People records are not included in this device's offline projection.",
  collections: "Collections need the connected workspace to load their canonical membership.",
  prompts: "Prompt templates remain read-only and are not cached on this device.",
  crew: "Crew profiles are read-only offline. Connect to see the latest availability and permissions.",
  planning: "Planning previews require the connected workspace; no dates are created offline.",
};

function textPayload(record: OfflineWorkspaceRecord) {
  const payload = record.payload;
  if (!payload || typeof payload !== "object") return { title: record.id, notes: "" };
  const value = payload as Record<string, unknown>;
  const title = [value.title, value.name].find((item): item is string => typeof item === "string");
  return { title: title ?? record.id, notes: typeof value.notes === "string" ? value.notes : typeof value.description === "string" ? value.description : "" };
}

function nodeFromRecord(record: OfflineWorkspaceRecord): LocalNode | null {
  const kind = record.kind.toLowerCase();
  const nodeKind: NodeKind | null = kind === "project_area" || kind === "area" ? "area" : kind === "project" ? "project" : kind === "quest_group" || kind === "quest" ? (kind === "quest_group" ? "quest" : "task") : null;
  if (!nodeKind) return null;
  const { title, notes } = textPayload(record);
  const payload = record.payload && typeof record.payload === "object" ? record.payload as Record<string, unknown> : {};
  const parentId = typeof payload.parentId === "string" ? payload.parentId : typeof payload.projectId === "string" ? payload.projectId : null;
  return {
    id: record.id, kind: nodeKind, title, notes, parentId,
    archived: record.status === "archived", weekly: payload.weekly === true,
    order: typeof payload.order === "number" ? payload.order : 0,
    status: typeof record.status === "string" ? record.status : typeof payload.status === "string" ? payload.status : "active",
    version: record.version, updatedAt: record.updatedAt ?? new Date().toISOString(), optimistic: record.optimistic, base: record.payload,
  };
}

function snapshotNodes(snapshots: StoredOfflineSnapshot[]): LocalNode[] {
  const output: LocalNode[] = [];
  for (const snapshot of snapshots) {
    if (snapshot.project)
      output.push({ id: snapshot.project.id, kind: "project", title: snapshot.project.name, notes: snapshot.project.description, parentId: null, archived: snapshot.project.state === "archived", weekly: false, order: 0, status: snapshot.project.state, version: snapshot.project.version, updatedAt: snapshot.project.updatedAt });
    for (const quest of snapshot.questSummaries)
      output.push({ id: quest.id, kind: "task", title: quest.title, notes: quest.blockedReason ?? "", parentId: quest.projectId, archived: false, weekly: false, order: 0, status: quest.status, version: quest.version, updatedAt: quest.updatedAt });
    if (snapshot.selectedQuest)
      output.push({ id: snapshot.selectedQuest.id, kind: "task", title: snapshot.selectedQuest.title, notes: snapshot.selectedQuest.notes, parentId: snapshot.selectedQuest.projectId, archived: false, weekly: false, order: 0, status: snapshot.selectedQuest.status, version: snapshot.selectedQuest.version, updatedAt: snapshot.selectedQuest.updatedAt });
  }
  return output;
}

function uniqueNodes(nodes: LocalNode[]) {
  const map = new Map<string, LocalNode>();
  for (const node of nodes) map.set(`${node.kind}:${node.id}`, node);
  return [...map.values()];
}

function queueFromOutbox(entries: OfflineOutboxEntry[]): QueueRow[] {
  return entries.map((entry) => ({ id: entry.requestId, kind: entry.kind, title: typeof entry.changes === "object" && entry.changes !== null && "title" in entry.changes ? String((entry.changes as { title: unknown }).title) : `${entry.action} ${entry.kind}`, status: entry.status, error: entry.lastError, source: "mutation" }));
}

function wireKind(kind: NodeKind): string {
  return kind === "area" ? "project_area" : kind === "quest" ? "quest_group" : kind === "task" ? "quest" : "project";
}

function captureRows(entries: CaptureOutboxRecord[], source: QueueRow["source"]): QueueRow[] {
  return entries.map((entry) => ({ id: entry.requestId, kind: entry.kind ?? "capture", title: entry.text.slice(0, 70), status: entry.status, error: entry.lastError, source }));
}

function viewFromPath(path: string): View {
  if (path.includes("scratch") || path.includes("capture")) return "scratch";
  if (path.includes("library") || path.includes("collections")) return path.includes("collections") ? "collections" : "library";
  if (path.includes("people")) return "people";
  if (path.includes("crew")) return "crew";
  if (path.includes("prompts")) return "prompts";
  if (path.includes("planning") || path.includes("recurrence")) return "planning";
  if (path.includes("history") || path.includes("runs")) return "history";
  if (path.includes("search")) return "search";
  if (path.includes("weekly") || path.includes("hideout")) return "weekly";
  if (path.includes("task") || path.includes("quest") || path.includes("project")) return "tasks";
  if (path.includes("device")) return "device";
  return "today";
}

export function OfflineWorkspace({ initialPath }: { initialPath?: string } = {}) {
  const client = useMemo(() => getOfflineWorkspaceClient(), []);
  const [view, setView] = useState<View>(() => viewFromPath(initialPath ?? (typeof window === "undefined" ? "/offline" : window.location.pathname)));
  const [state, setState] = useState<OfflineWorkspaceState>(client.getState());
  const [records, setRecords] = useState<OfflineWorkspaceRecord[]>([]);
  const [snapshots, setSnapshots] = useState<StoredOfflineSnapshot[]>([]);
  const [captures, setCaptures] = useState<CaptureOutboxRecord[]>([]);
  const [workspaceQueue, setWorkspaceQueue] = useState<WorkspaceCaptureRecord[]>([]);
  const [taskQueue, setTaskQueue] = useState<TaskOutboxRecord[]>([]);
  const [mutationQueue, setMutationQueue] = useState<OfflineOutboxEntry[]>([]);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [formKind, setFormKind] = useState<NodeKind | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formParent, setFormParent] = useState("");

  const refresh = useCallback(async () => {
    const [nextRecords, nextSnapshots, nextCaptures, nextWorkspace, nextTasks, nextMutations] = await Promise.all([
      client.listRecords(undefined, true).catch(() => []), listOfflineSnapshots().catch(() => []), listCaptureOutbox().catch(() => []), listWorkspaceCaptureOutbox().catch(() => []), listTaskOutbox().catch(() => []), client.listOutbox().catch(() => []),
    ]);
    setRecords(nextRecords); setSnapshots(nextSnapshots); setCaptures(nextCaptures); setWorkspaceQueue(nextWorkspace); setTaskQueue(nextTasks); setMutationQueue(nextMutations);
  }, [client]);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = client.subscribe((event) => { if (mounted && event.type === "state") setState(event.state); });
    void client.start().then(refresh).catch(() => refresh());
    return () => { mounted = false; unsubscribe(); client.stop(); };
  }, [client, refresh]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const deep = params.get("deep");
    const requested = params.get("view");
    if (requested && NAV.some(([key]) => key === requested)) window.setTimeout(() => setView(requested as View), 0);
    if (deep) window.setTimeout(() => setNotice(`You opened ${deep} while disconnected. Showing the closest cached workspace view.`), 0);
  }, []);

  const serverNodes = useMemo(() => records.map(nodeFromRecord).filter((node): node is LocalNode => Boolean(node)), [records]);
  const nodes = useMemo(() => uniqueNodes([...serverNodes, ...snapshotNodes(snapshots)]), [serverNodes, snapshots]);
  const activeNodes = nodes.filter((node) => !node.archived);
  const visibleNodes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (needle ? activeNodes.filter((node) => `${node.title} ${node.notes}`.toLowerCase().includes(needle)) : activeNodes).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  }, [activeNodes, query]);
  const queue = useMemo(() => [
    ...queueFromOutbox(mutationQueue),
    ...captureRows(captures, "capture"),
    ...workspaceQueue.map((entry) => ({ id: entry.requestId, kind: entry.type, title: entry.title, status: entry.status, error: entry.lastError, source: "workspace" as const })),
    ...taskQueue.map((entry) => ({ id: entry.requestId, kind: "task", title: entry.title, status: entry.status, error: entry.lastError, source: "task" as const })),
  ], [mutationQueue, captures, workspaceQueue, taskQueue]);
  async function mutate(kind: string, id: string, action: OfflineMutationAction | "convert" | "reorder" | "start", baseVersion: number, changes?: unknown, base?: unknown) {
    try {
      await client.enqueueMutation({ kind, id, action: action as OfflineMutationAction, baseVersion, base, changes });
      setNotice(state.online ? "Saved locally and queued for sync." : "Saved on this device. Queued until Momentum reconnects.");
      await refresh();
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "This offline change was not saved."); }
  }

  async function createNode() {
    if (!formKind || !formTitle.trim()) return;
    const id = createBrowserRequestId();
    const nextNode: LocalNode = { id, kind: formKind, title: formTitle.trim(), notes: formNotes.trim(), parentId: formParent || null, archived: false, weekly: formKind === "task", order: activeNodes.length, status: "active", version: 1, updatedAt: new Date().toISOString(), optimistic: true };
    await mutate(wireKind(formKind), id, "create", 0, { title: nextNode.title, name: formKind === "project" || formKind === "area" ? nextNode.title : undefined, notes: nextNode.notes, parentId: nextNode.parentId, weekly: nextNode.weekly, order: nextNode.order });
    setFormKind(null); setFormTitle(""); setFormNotes(""); setFormParent("");
  }

  async function archiveNode(node: LocalNode) {
    if (node.base === undefined) { setNotice("This pinned copy is read-only. Refresh the workspace before editing it."); return; }
    await mutate(wireKind(node.kind), node.id, "archive", node.version, {}, node.base);
  }
  async function restoreNode(node: LocalNode) {
    if (node.base === undefined) { setNotice("This pinned copy is read-only. Refresh the workspace before editing it."); return; }
    await mutate(wireKind(node.kind), node.id, "restore", node.version, {}, node.base);
  }
  async function toggleWeek(node: LocalNode) {
    if (node.base === undefined) { setNotice("This pinned copy is read-only. Refresh the workspace before editing its week."); return; }
    const monday = new Date(); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const weekId = monday.toISOString().slice(0, 10);
    const weekRecord = records.find((record) => record.kind === "weekly_week" && record.id === weekId);
    const current = activeNodes.filter((item) => item.weekly && item.id !== node.id).sort((a, b) => a.order - b.order);
    const items = node.weekly ? current : [...current, node];
    await mutate("weekly_week", weekId, "reorder", weekRecord?.version ?? 0, { items: items.map((item) => ({ kind: item.kind === "quest" ? "quest" : "task", id: item.id })) }, weekRecord?.payload ?? {});
  }
  async function moveWeek(node: LocalNode, direction: -1 | 1) {
    const weekly = activeNodes.filter((item) => item.weekly).sort((a, b) => a.order - b.order);
    const at = weekly.findIndex((item) => item.id === node.id); const target = at + direction;
    if (at < 0 || target < 0 || target >= weekly.length) return;
    const items = [...weekly]; [items[at], items[target]] = [items[target], items[at]];
    const monday = new Date(); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const weekId = monday.toISOString().slice(0, 10);
    const weekRecord = records.find((record) => record.kind === "weekly_week" && record.id === weekId);
    await mutate("weekly_week", weekId, "reorder", weekRecord?.version ?? 0, { items: items.map((item) => ({ kind: item.kind === "quest" ? "quest" : "task", id: item.id })) }, weekRecord?.payload ?? {});
  }

  async function startTask(node: LocalNode) {
    const hasCrew = records.some((record) => ["crew", "agent", "companion"].includes(record.kind.toLowerCase()));
    const hasPrompt = records.some((record) => ["prompt", "prompt_template", "workflow_prompt"].includes(record.kind.toLowerCase()));
    if (!hasCrew || !hasPrompt) {
      setNotice("Start is unavailable offline because no cached crew and prompt are available. Connect before starting this task.");
      setView("device");
      return;
    }
    await mutate("quest", node.id, "start", node.version, { goal: node.title, executionMode: "simulated", agentId: "auto", agentVersion: 1, promptBody: "", promptVersion: 1, selection: "auto", includeQuestNotes: true }, node);
  }

  const title = NAV.find(([key]) => key === view)?.[1] ?? "Offline workspace";
  const isOffline = !state.online;
  return <main className={styles.shell}>
    <header className={styles.header}>
      <Link className={styles.brand} href="/" prefetch={false}>Momentum <span>· offline</span></Link>
      <div className={styles.headerActions}><span className={styles.status}><i className={`${styles.dot} ${!isOffline ? styles.online : ""}`} aria-hidden="true" />{isOffline ? "Offline · local changes queue" : state.syncing ? "Connected · syncing" : "Connected"}</span><Link className={`${styles.button} ${styles.quiet}`} href="/capture" prefetch={false}>Capture</Link><Link className={`${styles.button} ${styles.quiet}`} href="/" prefetch={false}>Hideout</Link></div>
    </header>
    <div className={styles.layout}>
      <aside className={styles.sidebar} aria-label="Offline workspace navigation"><p className={styles.eyebrow}>Offline workspace</p><nav className={styles.nav}>{NAV.map(([key, label, detail]) => <button key={key} type="button" aria-current={view === key ? "page" : undefined} onClick={() => setView(key)}><span>{label}<small>{detail}</small></span>{key === "device" && state.pending > 0 ? <span className={`${styles.badge} ${styles.queued}`}>{state.pending}</span> : null}</button>)}</nav></aside>
      <section className={styles.main}>
        <div className={styles.hero}><div><p className={styles.eyebrow}>Read and work locally</p><h1>{title}</h1><p className={styles.subtle}>Pinned records and local intents stay available here. Server truth is checked when you reconnect.</p></div><div className={styles.actions}><button type="button" className={styles.primary} onClick={() => setFormKind("task")}>+ Task</button><button type="button" onClick={() => setView("device")}>Device status</button></div></div>
        {notice && <div className={styles.notice} role="status"><strong>{notice}</strong><button className={styles.quiet} type="button" onClick={() => setNotice(null)}>Dismiss</button></div>}
        {(view === "today" || view === "tasks" || view === "weekly") && <TaskView view={view} nodes={visibleNodes} allNodes={nodes} query={query} setQuery={setQuery} onCreate={setFormKind} onArchive={archiveNode} onRestore={restoreNode} onWeek={toggleWeek} onMove={moveWeek} onStart={startTask} />}
        {view === "scratch" && <ScratchView captures={captures} onConvert={async (capture, target) => { const id = createBrowserRequestId(); await mutate(target === "task" ? "quest" : "library", id, "convert", 0, { target, sourceItemId: capture.requestId, title: capture.text }); setNotice(`${target[0].toUpperCase()}${target.slice(1)} conversion queued. The original capture remains until the server confirms it.`); }} />}
        {view === "library" && <LibraryView snapshots={snapshots} captures={captures} />}
        {view === "search" && <SearchView query={query} setQuery={setQuery} nodes={visibleNodes} captures={captures} />}
        {view === "history" && <HistoryView queue={queue} />}
        {view === "device" && <DeviceView state={state} queue={queue} onSync={() => void client.sync().then(refresh)} />}
        {view !== "today" && view !== "tasks" && view !== "weekly" && view !== "scratch" && view !== "library" && view !== "search" && view !== "history" && view !== "device" && <UnavailableView message={UNSUPPORTED[view]} />}
      </section>
    </div>
    <nav className={styles.bottomNav} aria-label="Primary navigation">{NAV.slice(0, 5).map(([key, label]) => <button key={key} type="button" aria-current={view === key ? "page" : undefined} onClick={() => setView(key)}>{label}</button>)}</nav>
    {formKind && <CreateDialog kind={formKind} title={formTitle} notes={formNotes} parent={formParent} nodes={nodes} onTitle={setFormTitle} onNotes={setFormNotes} onParent={setFormParent} onSave={() => void createNode()} onClose={() => setFormKind(null)} />}
  </main>;
}

function TaskView({ view, nodes, allNodes, query, setQuery, onCreate, onArchive, onRestore, onWeek, onMove, onStart }: { view: View; nodes: LocalNode[]; allNodes: LocalNode[]; query: string; setQuery: (value: string) => void; onCreate: (kind: NodeKind) => void; onArchive: (node: LocalNode) => void; onRestore: (node: LocalNode) => void; onWeek: (node: LocalNode) => void; onMove: (node: LocalNode, direction: -1 | 1) => void; onStart: (node: LocalNode) => void; }) {
  const roots = nodes.filter((node) => node.kind === "area" || node.kind === "project" || !node.parentId);
  const children = (parentId: string) => nodes.filter((node) => node.parentId === parentId);
  const render = (node: LocalNode, depth = 0): ReactNode => <div key={`${node.kind}:${node.id}`} className={styles.treeRow} style={{ "--depth": depth } as CSSProperties}><div className={styles.treeTitle}><span><strong>{node.title}</strong><span className={styles.meta}> · {node.kind} · {node.status}</span></span>{node.optimistic && <span className={`${styles.badge} ${styles.queued}`}>Queued</span>}</div><p className={styles.meta}>{node.notes || "No notes stored on this device."}</p><div className={styles.rowActions}>{node.kind === "project" || node.kind === "quest" ? <button type="button" onClick={() => onCreate("task")}>+ task</button> : null}{node.kind === "task" ? <><button type="button" onClick={() => onWeek(node)}>{node.weekly ? "Remove from week" : "Add to week"}</button><button type="button" onClick={() => onStart(node)}>Queue start</button><button type="button" onClick={() => onMove(node, -1)} aria-label={`Move ${node.title} earlier`}>↑</button><button type="button" onClick={() => onMove(node, 1)} aria-label={`Move ${node.title} later`}>↓</button></> : null}<button type="button" onClick={() => onArchive(node)}>Archive</button></div>{children(node.id).map((child) => render(child, depth + 1))}</div>;
  const archive = allNodes.filter((node) => node.archived);
  return <><div className={styles.toolbar}><input aria-label="Search offline tasks" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this device" /><div className={styles.actions}><button type="button" onClick={() => onCreate("area")}>+ Area</button><button type="button" onClick={() => onCreate("project")}>+ Project</button><button type="button" onClick={() => onCreate("quest")}>+ Quest</button></div></div>{view === "weekly" ? <section className={styles.panel}><h2>This Week</h2><p className={styles.subtle}>Order is stored locally and the reorder intent is queued for sync.</p><div className={styles.tree}>{nodes.filter((node) => node.weekly).map((node) => render(node))}</div></section> : <section className={styles.panel}><h2>{view === "today" ? "Your offline week" : "Task hierarchy"}</h2><div className={styles.tree}>{roots.map((node) => render(node))}</div>{!roots.length && <p className={styles.empty}>No task records are cached yet. Pin a project or task while connected, or create a local task.</p>}</section>}{archive.length > 0 && <details className={styles.panel}><summary>Archived locally ({archive.length})</summary><div className={styles.tree}>{archive.map((node) => <div key={node.id} className={styles.treeRow}><strong>{node.title}</strong><button type="button" onClick={() => onRestore(node)}>Restore</button></div>)}</div></details>}</>;
}

function ScratchView({ captures, onConvert }: { captures: CaptureOutboxRecord[]; onConvert: (capture: CaptureOutboxRecord, target: "task" | "note" | "review") => void; }) { return <section className={styles.panel}><h2>Scratch on this device</h2><p className={styles.subtle}>Conversions queue an explicit intent. Nothing is reported as saved to Library until the server acknowledges it.</p><ul className={styles.scratchList}>{captures.map((capture) => <li className={styles.scratchItem} key={capture.requestId}><h3>{capture.text.slice(0, 100) || "Untitled capture"}</h3><p>{capture.context || "No context."}</p><p className={styles.meta}>Status: {capture.status}{capture.lastError ? ` · ${capture.lastError}` : ""}</p><div className={styles.scratchActions}><button type="button" onClick={() => onConvert(capture, "task")}>Task</button><button type="button" onClick={() => onConvert(capture, "note")}>Note</button><button type="button" onClick={() => onConvert(capture, "review")}>Review</button></div></li>)}</ul>{!captures.length && <p className={styles.empty}>No queued captures on this device.</p>}</section>; }
function LibraryView({ snapshots, captures }: { snapshots: StoredOfflineSnapshot[]; captures: CaptureOutboxRecord[] }) { return <><section className={styles.notice}><strong>Canonical Library is connection-backed.</strong><p>These are the local captures and pinned work copies available without claiming that the server Library is complete.</p></section><section className={styles.panel}><h2>Pinned work copies</h2><ul className={styles.copyList}>{snapshots.map((snapshot) => <li key={`${snapshot.kind}:${snapshot.id}`}><span><strong>{snapshot.project?.name ?? snapshot.selectedQuest?.title ?? "Untitled copy"}</strong><br /><span className={styles.meta}>{snapshot.kind} · checked {new Date(snapshot.validatedAt).toLocaleString()}</span></span><span className={styles.badge}>Read-only</span></li>)}</ul>{!snapshots.length && <p className={styles.empty}>No pinned copies yet.</p>}</section><section className={styles.panel}><h2>Local captures</h2><ul className={styles.copyList}>{captures.map((capture) => <li key={capture.requestId}><span>{capture.text}</span><span className={`${styles.badge} ${capture.status === "conflict" ? styles.conflict : styles.queued}`}>{capture.status}</span></li>)}</ul></section></>; }
function SearchView({ query, setQuery, nodes, captures }: { query: string; setQuery: (value: string) => void; nodes: LocalNode[]; captures: CaptureOutboxRecord[] }) { return <section className={styles.panel}><label>Search this device<input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title or notes" /></label><h2>Results</h2><div className={styles.tree}>{nodes.map((node) => <div key={node.id} className={styles.treeRow}><strong>{node.title}</strong><span className={styles.meta}>{node.kind} · {node.status}</span></div>)}{captures.filter((capture) => `${capture.text} ${capture.context}`.toLowerCase().includes(query.toLowerCase())).map((capture) => <div key={capture.requestId} className={styles.treeRow}><strong>{capture.text}</strong><span className={styles.meta}>scratch · {capture.status}</span></div>)}</div></section>; }
function HistoryView({ queue }: { queue: QueueRow[] }) { return <section className={styles.panel}><h2>Local history</h2><p className={styles.subtle}>This is device activity, not the canonical server audit trail.</p>{queue.length ? <ul className={styles.copyList}>{queue.map((item) => <li key={`${item.source}:${item.id}`}><span>{item.title}</span><span className={styles.meta}>{item.kind} · {item.status}</span></li>)}</ul> : <p className={styles.empty}>No offline actions yet.</p>}</section>; }
function DeviceView({ state, queue, onSync }: { state: OfflineWorkspaceState; queue: QueueRow[]; onSync: () => void }) { return <><section className={styles.panel}><h2>Device status</h2><div className={styles.status}><i className={`${styles.dot} ${state.online ? styles.online : ""}`} aria-hidden="true" />{state.online ? "Connected" : "Offline"} · {state.enrolled ? "Device enrolled" : "Enrollment pending"} · {state.bootstrapped ? "Projection available" : "Projection not loaded"}</div><p className={styles.subtle}>Queued changes are intents only. Starts stay queued until the connected server validates the cached task, agent, prompt, and base version.</p><button type="button" disabled={!state.online || state.syncing} onClick={onSync}>{state.syncing ? "Syncing…" : "Sync now"}</button></section><section className={styles.queue}><h2>Queued and conflicted work ({queue.length})</h2>{queue.map((entry) => <div className={styles.queueRow} key={`${entry.source}:${entry.id}`}><div className={styles.queueInfo}><strong>{entry.title}</strong><small>{entry.kind} · {entry.status}{entry.error ? ` · ${entry.error}` : ""}</small></div>{entry.status === "conflict" && <Link className={styles.button} href="/" prefetch={false}>Review online</Link>}</div>)}{!queue.length && <p className={styles.empty}>Nothing is queued on this device.</p>}</section></>; }
function UnavailableView({ message }: { message: string }) { return <section className={styles.notice}><strong>Read-only offline view</strong><p>{message}</p><Link className={styles.button} href="/" prefetch={false}>Reconnect to Momentum</Link></section>; }
function CreateDialog({ kind, title, notes, parent, nodes, onTitle, onNotes, onParent, onSave, onClose }: { kind: NodeKind; title: string; notes: string; parent: string; nodes: LocalNode[]; onTitle: (value: string) => void; onNotes: (value: string) => void; onParent: (value: string) => void; onSave: () => void; onClose: () => void; }) { const parents = nodes.filter((node) => (kind === "project" && node.kind === "area") || (kind === "quest" && node.kind === "project") || (kind === "task" && (node.kind === "project" || node.kind === "quest"))); return <div role="dialog" aria-modal="true" aria-labelledby="offline-create-heading" className={styles.notice}><h2 id="offline-create-heading">Create {kind}</h2><div className={styles.form}><label>Title<input autoFocus value={title} onChange={(e) => onTitle(e.target.value)} /></label><label>Notes<textarea value={notes} onChange={(e) => onNotes(e.target.value)} /></label>{parents.length ? <label>Parent<select value={parent} onChange={(e) => onParent(e.target.value)}><option value="">No parent</option>{parents.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label> : null}<div className={styles.actions}><button type="button" className={styles.primary} disabled={!title.trim()} onClick={onSave}>Queue create</button><button type="button" onClick={onClose}>Cancel</button></div></div></div>; }
