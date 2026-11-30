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
import { listOfflineSnapshots, refreshOfflineSnapshot, removeOfflineSnapshot } from "../lib/offline-snapshots";
import type { StoredOfflineSnapshot } from "../lib/offline-snapshot-contract";
import { archiveCapture, listCaptureOutbox, submitCapture, type CaptureLibraryItem, type CaptureOutboxRecord } from "../lib/capture-outbox";
import {
  listWorkspaceCaptureOutbox,
  type WorkspaceCaptureRecord,
} from "../lib/workspace-capture-outbox";
import { listTaskOutbox, type TaskOutboxRecord } from "../lib/task-outbox";
import {
  createAttachmentUploadRecord,
  enqueueAttachmentUpload,
  listAttachmentUploads,
  type AttachmentUploadRecord,
} from "../lib/attachment-outbox";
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
  const [uploads, setUploads] = useState<AttachmentUploadRecord[]>([]);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [formKind, setFormKind] = useState<NodeKind | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formParent, setFormParent] = useState("");
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureMode, setCaptureMode] = useState<"capture" | "task" | "review">("capture");
  const [captureText, setCaptureText] = useState("");
  const [captureContext, setCaptureContext] = useState("");
  const [undoItem, setUndoItem] = useState<CaptureLibraryItem | null>(null);

  const refresh = useCallback(async () => {
    const [nextRecords, nextSnapshots, nextCaptures, nextWorkspace, nextTasks, nextMutations, nextUploads] = await Promise.all([
      client.listRecords(undefined, true).catch(() => []), listOfflineSnapshots().catch(() => []), listCaptureOutbox().catch(() => []), listWorkspaceCaptureOutbox().catch(() => []), listTaskOutbox().catch(() => []), client.listOutbox().catch(() => []), listAttachmentUploads().catch(() => []),
    ]);
    setRecords(nextRecords); setSnapshots(nextSnapshots); setCaptures(nextCaptures); setWorkspaceQueue(nextWorkspace); setTaskQueue(nextTasks); setMutationQueue(nextMutations); setUploads(nextUploads);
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
    const capture = params.get("capture");
    if (capture === "1" || capture === "task" || capture === "review") window.setTimeout(() => { setCaptureOpen(true); setCaptureMode(capture === "1" ? "capture" : capture); }, 0);
    if (requested && NAV.some(([key]) => key === requested)) window.setTimeout(() => setView(requested as View), 0);
    if (deep) window.setTimeout(() => setNotice(`You opened ${deep} while disconnected. Showing the closest cached workspace view.`), 0);
  }, []);

  async function saveQuickCapture() {
    if (!captureText.trim()) return;
    const result = await submitCapture({ requestId: createBrowserRequestId(), text: captureText.trim(), context: captureContext.trim() || undefined, kind: captureMode === "review" ? "Review" : "Scratch", quickCapture: true });
    if (result.status === "saved") { setUndoItem(result.item); setNotice("Saved to Library. Undo archives the new item."); } else setNotice(result.message);
    setCaptureText(""); setCaptureContext(""); await refresh();
  }
  async function undoQuickCapture() {
    if (!undoItem) return;
    await archiveCapture(undoItem.id, undoItem.version);
    setUndoItem(null); setNotice("Capture archived. It remains recoverable online."); await refresh();
  }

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
  async function mutate(kind: string, id: string, action: OfflineMutationAction | "convert" | "reorder" | "start", baseVersion: number, changes?: unknown, base?: unknown, dependencies?: string[]) {
    try {
      await client.enqueueMutation({ kind, id, action: action as OfflineMutationAction, baseVersion, base, changes, dependencies });
      setNotice(state.online ? "Saved locally and queued for sync." : "Saved on this device. Queued until Momentum reconnects.");
      await refresh();
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "This offline change was not saved."); }
  }

  async function createNode() {
    if (!formKind || !formTitle.trim()) return;
    const id = createBrowserRequestId();
    const nextNode: LocalNode = { id, kind: formKind, title: formTitle.trim(), notes: formNotes.trim(), parentId: formParent || null, archived: false, weekly: formKind === "task", order: activeNodes.length, status: "active", version: 1, updatedAt: new Date().toISOString(), optimistic: true };
    const parent = nodes.find((node) => node.id === formParent);
    const changes = formKind === "area"
      ? { name: nextNode.title, description: nextNode.notes }
      : formKind === "project"
        ? { name: nextNode.title, description: nextNode.notes, ...(parent?.kind === "project" ? { parentProjectId: parent.id } : {}), ...(parent?.kind === "area" ? { areaId: parent.id } : {}) }
        : formKind === "quest"
          ? { title: nextNode.title, notes: nextNode.notes, ...(parent?.kind === "project" ? { projectId: parent.id } : {}) }
          : { title: nextNode.title, notes: nextNode.notes, ...(parent?.kind === "project" ? { projectId: parent.id } : {}), ...(parent?.kind === "quest" ? { questGroupId: parent.id } : {}) };
    const dependency = parent && mutationQueue.find((entry) => entry.id === parent.id)?.requestId;
    await mutate(wireKind(formKind), id, "create", 0, changes, {}, dependency ? [dependency] : undefined);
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
    const agent = records.find((record) => record.kind === "crew" && record.payload && typeof record.payload === "object" && (record.payload as Record<string, unknown>).enabled === true);
    const prompt = records.find((record) => record.kind === "prompt" && record.payload && typeof record.payload === "object" && typeof (record.payload as Record<string, unknown>).body === "string" && Boolean((record.payload as Record<string, unknown>).body));
    if (!agent || !prompt || !node.base) {
      setNotice("Start is unavailable offline until this device has the current task, an enabled crew profile, and its prompt body.");
      setView("device");
      return;
    }
    await mutate("quest", node.id, "start", node.version, { goal: node.title, executionMode: "simulated", agentId: agent.id, agentVersion: agent.version, promptBody: (prompt.payload as Record<string, unknown>).body, promptVersion: prompt.version, selection: "auto", includeQuestNotes: true }, node.base);
  }

  async function editRecord(record: OfflineWorkspaceRecord, changes: Record<string, unknown>) {
    await mutate(record.kind, record.id, "update", record.version, changes, record.payload);
  }
  async function uploadAttachment(itemId: string, file: File) {
    try {
      const record = await createAttachmentUploadRecord({ itemId, file, position: uploads.filter((upload) => upload.itemId === itemId).length });
      await enqueueAttachmentUpload(record);
      setNotice("Attachment bytes are stored on this device and queued for upload; the Library remains unchanged until sync confirms them.");
      await refresh();
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "Attachment could not be queued."); }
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
        {captureOpen && <CapturePanel mode={captureMode} text={captureText} context={captureContext} onText={setCaptureText} onContext={setCaptureContext} onSave={() => void saveQuickCapture()} onClose={() => setCaptureOpen(false)} undoItem={undoItem} onUndo={() => void undoQuickCapture()} />}
        {(view === "today" || view === "tasks" || view === "weekly") && <TaskView view={view} nodes={visibleNodes} allNodes={nodes} query={query} setQuery={setQuery} onCreate={(kind, parent) => { setFormKind(kind); setFormParent(parent ?? ""); }} onArchive={archiveNode} onRestore={restoreNode} onWeek={toggleWeek} onMove={moveWeek} onStart={startTask} onEdit={(record, changes) => { const title = window.prompt("Task title", String(changes.title ?? "")); if (title?.trim()) void editRecord(record, { ...changes, title: title.trim() }); }} />}
        {view === "scratch" && <ScratchView captures={captures} onConvert={async (capture, target) => { const saved = await submitCapture({ requestId: capture.requestId, text: capture.text, context: capture.context, kind: capture.kind, quickCapture: capture.quickCapture }); if (saved.status !== "saved") { setNotice("This capture is still device-only. Reconnect to confirm it before converting."); return; } await mutate("library", saved.item.id, "convert", saved.item.version, { target }, saved.item); setNotice(`${target[0].toUpperCase()}${target.slice(1)} conversion queued for the confirmed Library item.`); }} />}
        {view === "library" && <LibraryView records={records} snapshots={snapshots} captures={captures} uploads={uploads} onEdit={editRecord} onArchive={(record) => void mutate(record.kind, record.id, "archive", record.version, {}, record.payload)} onRestore={(record) => void mutate(record.kind, record.id, "restore", record.version, {}, record.payload)} onUpload={uploadAttachment} onRefreshPinned={async (snapshot) => { await refreshOfflineSnapshot(snapshot.kind, snapshot.id); await refresh(); }} onRemovePinned={async (snapshot) => { await removeOfflineSnapshot(snapshot.kind, snapshot.id); await refresh(); }} />}
        {view === "search" && <SearchView query={query} setQuery={setQuery} nodes={visibleNodes} captures={captures} records={records} onOpen={(kind) => setView(kind)} />}
        {view === "people" && <PeopleView records={records} onEdit={editRecord} onCreate={(changes) => void mutate("person", createBrowserRequestId(), "create", 0, changes)} />}
        {view === "collections" && <CollectionView records={records} onCreate={(changes) => void mutate("review_collection", createBrowserRequestId(), "create", 0, changes)} />}
        {view === "prompts" && <PromptView records={records} onEdit={editRecord} />}
        {view === "crew" && <CrewView records={records} />}
        {view === "planning" && <PlanningView records={records} />}
        {view === "history" && <HistoryView queue={queue} records={records} />}
        {view === "device" && <DeviceView state={state} queue={queue} entries={mutationQueue} onSync={() => void client.sync().then(refresh)} onRetry={(entry) => void client.retryMutation(entry).then(refresh)} onCancel={(requestId) => void client.cancelMutation(requestId).then(refresh)} onResolve={(entry) => void client.getRecord(entry.kind, entry.id).then((record) => record ? client.resolveConflict(entry.requestId, { action: "update", baseVersion: record.version, base: record.payload, changes: entry.changes }).then(refresh) : setNotice("The current server copy is not cached; reconnect to resolve this conflict."))} />}
        {view !== "today" && view !== "tasks" && view !== "weekly" && view !== "scratch" && view !== "library" && view !== "search" && view !== "history" && view !== "device" && <UnavailableView message={UNSUPPORTED[view]} />}
      </section>
    </div>
    <nav className={styles.bottomNav} aria-label="Primary navigation">{NAV.slice(0, 5).map(([key, label]) => <button key={key} type="button" aria-current={view === key ? "page" : undefined} onClick={() => setView(key)}>{label}</button>)}</nav>
    {formKind && <CreateDialog kind={formKind} title={formTitle} notes={formNotes} parent={formParent} nodes={nodes} onTitle={setFormTitle} onNotes={setFormNotes} onParent={setFormParent} onSave={() => void createNode()} onClose={() => setFormKind(null)} />}
  </main>;
}

function TaskView({ view, nodes, allNodes, query, setQuery, onCreate, onArchive, onRestore, onWeek, onMove, onStart, onEdit }: { view: View; nodes: LocalNode[]; allNodes: LocalNode[]; query: string; setQuery: (value: string) => void; onCreate: (kind: NodeKind, parent?: string) => void; onArchive: (node: LocalNode) => void; onRestore: (node: LocalNode) => void; onWeek: (node: LocalNode) => void; onMove: (node: LocalNode, direction: -1 | 1) => void; onStart: (node: LocalNode) => void; onEdit: (record: OfflineWorkspaceRecord, changes: Record<string, unknown>) => void; }) {
  const roots = nodes.filter((node) => node.kind === "area" || node.kind === "project" || !node.parentId);
  const children = (parentId: string) => nodes.filter((node) => node.parentId === parentId);
  const render = (node: LocalNode, depth = 0): ReactNode => { const payload = node.base && typeof node.base === "object" ? node.base as Record<string, unknown> : {}; const record: OfflineWorkspaceRecord = { key: `${wireKind(node.kind)}:${node.id}`, id: node.id, kind: wireKind(node.kind), version: node.version, payload: node.base ?? {}, localRevision: 0 }; return <div key={`${node.kind}:${node.id}`} className={styles.treeRow} style={{ "--depth": depth } as CSSProperties}><div className={styles.treeTitle}><span><strong>{node.title}</strong><span className={styles.meta}> · {node.kind} · {node.status}</span></span>{node.optimistic && <span className={`${styles.badge} ${styles.queued}`}>Queued</span>}</div><p className={styles.meta}>{node.notes || "No notes stored on this device."}</p>{node.kind === "task" && <p className={styles.meta}>Estimate: {typeof payload.estimateMinutes === "number" ? `${payload.estimateMinutes} min` : "not set"} · Prerequisites: {typeof payload.prerequisiteBlocked === "boolean" && payload.prerequisiteBlocked ? "blocked" : "clear"}</p>}<div className={styles.rowActions}>{node.kind === "project" || node.kind === "quest" ? <button type="button" onClick={() => onCreate("task", node.id)}>+ task</button> : null}{node.kind === "task" ? <><button type="button" onClick={() => onWeek(node)}>{node.weekly ? "Remove from week" : "Add to week"}</button><button type="button" onClick={() => onStart(node)}>Queue start</button><button type="button" onClick={() => onMove(node, -1)} aria-label={`Move ${node.title} earlier`}>↑</button><button type="button" onClick={() => onMove(node, 1)} aria-label={`Move ${node.title} later`}>↓</button></> : null}<button type="button" onClick={() => onEdit(record, { title: node.title, notes: node.notes })}>Edit</button><button type="button" onClick={() => onArchive(node)}>Archive</button></div>{children(node.id).map((child) => render(child, depth + 1))}</div>; };
  const archive = allNodes.filter((node) => node.archived);
  return <><div className={styles.toolbar}><input aria-label="Search offline tasks" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this device" /><div className={styles.actions}><button type="button" onClick={() => onCreate("area")}>+ Area</button><button type="button" onClick={() => onCreate("project")}>+ Project</button><button type="button" onClick={() => onCreate("quest")}>+ Quest</button></div></div>{view === "weekly" ? <section className={styles.panel}><h2>This Week</h2><p className={styles.subtle}>Order is stored locally and the reorder intent is queued for sync.</p><div className={styles.tree}>{nodes.filter((node) => node.weekly).map((node) => render(node))}</div></section> : <section className={styles.panel}><h2>{view === "today" ? "Your offline week" : "Task hierarchy"}</h2><div className={styles.tree}>{roots.map((node) => render(node))}</div>{!roots.length && <p className={styles.empty}>No task records are cached yet. Pin a project or task while connected, or create a local task.</p>}</section>}{archive.length > 0 && <details className={styles.panel}><summary>Archived locally ({archive.length})</summary><div className={styles.tree}>{archive.map((node) => <div key={node.id} className={styles.treeRow}><strong>{node.title}</strong><button type="button" onClick={() => onRestore(node)}>Restore</button></div>)}</div></details>}</>;
}

function ScratchView({ captures, onConvert }: { captures: CaptureOutboxRecord[]; onConvert: (capture: CaptureOutboxRecord, target: "task" | "note" | "review") => void; }) { return <section className={styles.panel}><h2>Scratch on this device</h2><p className={styles.subtle}>Conversions queue an explicit intent. Nothing is reported as saved to Library until the server acknowledges it.</p><ul className={styles.scratchList}>{captures.map((capture) => <li className={styles.scratchItem} key={capture.requestId}><h3>{capture.text.slice(0, 100) || "Untitled capture"}</h3><p>{capture.context || "No context."}</p><p className={styles.meta}>Status: {capture.status}{capture.lastError ? ` · ${capture.lastError}` : ""}</p><div className={styles.scratchActions}><button type="button" onClick={() => onConvert(capture, "task")}>Task</button><button type="button" onClick={() => onConvert(capture, "note")}>Note</button><button type="button" onClick={() => onConvert(capture, "review")}>Review</button></div></li>)}</ul>{!captures.length && <p className={styles.empty}>No queued captures on this device.</p>}</section>; }
function valueOf(record: OfflineWorkspaceRecord, key: string) { return record.payload && typeof record.payload === "object" ? (record.payload as Record<string, unknown>)[key] : undefined; }
function CapturePanel({ mode, text, context, onText, onContext, onSave, onClose, undoItem, onUndo }: { mode: "capture" | "task" | "review"; text: string; context: string; onText: (value: string) => void; onContext: (value: string) => void; onSave: () => void; onClose: () => void; undoItem: CaptureLibraryItem | null; onUndo: () => void }) { return <section className={styles.panel} aria-label="Quick Capture"><h2>{mode === "task" ? "Task capture" : mode === "review" ? "Review capture" : "Quick Capture"}</h2><div className={styles.form}><label>Text or URL<textarea autoFocus value={text} onChange={(event) => onText(event.target.value)} /></label><label>Context<input value={context} onChange={(event) => onContext(event.target.value)} /></label><div className={styles.actions}><button type="button" className={styles.primary} disabled={!text.trim()} onClick={onSave}>Save</button>{undoItem && <button type="button" onClick={onUndo}>Undo last save</button>}<button type="button" onClick={onClose}>Close</button></div></div></section>; }
function LibraryView({ records, snapshots, captures, uploads, onEdit, onArchive, onRestore, onUpload, onRefreshPinned, onRemovePinned }: { records: OfflineWorkspaceRecord[]; snapshots: StoredOfflineSnapshot[]; captures: CaptureOutboxRecord[]; uploads: AttachmentUploadRecord[]; onEdit: (record: OfflineWorkspaceRecord, changes: Record<string, unknown>) => void; onArchive: (record: OfflineWorkspaceRecord) => void; onRestore: (record: OfflineWorkspaceRecord) => void; onUpload: (itemId: string, file: File) => void; onRefreshPinned: (snapshot: StoredOfflineSnapshot) => Promise<void>; onRemovePinned: (snapshot: StoredOfflineSnapshot) => Promise<void>; }) {
  const items = records.filter((record) => record.kind === "library");
  return <><section className={styles.panel}><h2>Saved Library items ({items.length})</h2><p className={styles.subtle}>These are replicated canonical records, including their saved body and archive status.</p><ul className={styles.scratchList}>{items.map((record) => { const archived = valueOf(record, "status") === "archived" || valueOf(record, "archivedAt"); return <li className={styles.scratchItem} key={record.id}><h3>{String(valueOf(record, "title") ?? record.id)}</h3><p>{String(valueOf(record, "body") ?? "No body stored.")}</p><p className={styles.meta}>Tags: {Array.isArray(valueOf(record, "tags")) ? (valueOf(record, "tags") as unknown[]).join(", ") || "none" : "none"} · {archived ? "Archived" : "Active"}</p><div className={styles.scratchActions}><button type="button" onClick={() => onEdit(record, { title: window.prompt("Library title", String(valueOf(record, "title") ?? "")) ?? String(valueOf(record, "title") ?? ""), body: window.prompt("Library body", String(valueOf(record, "body") ?? "")) ?? String(valueOf(record, "body") ?? "") })}>Edit</button>{archived ? <button type="button" onClick={() => onRestore(record)}>Restore</button> : <button type="button" onClick={() => onArchive(record)}>Archive</button>}<label className={styles.button}>Add attachment<input type="file" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) onUpload(record.id, file); event.currentTarget.value = ""; }} /></label></div></li>; })}</ul>{!items.length && <p className={styles.empty}>No replicated Library items are available on this device.</p>}</section><section className={styles.panel}><h2>Attachment queue</h2>{uploads.length ? <ul className={styles.copyList}>{uploads.map((upload) => <li key={upload.requestId}><span>{upload.originalName} · {Math.ceil(upload.packedByteSize / 1024)} KiB</span><span className={styles.badge}>{upload.status}</span></li>)}</ul> : <p className={styles.empty}>No attachment uploads are queued.</p>}</section><section className={styles.panel}><h2>Pinned work copies</h2><ul className={styles.copyList}>{snapshots.map((snapshot) => <li key={`${snapshot.kind}:${snapshot.id}`}><span><strong>{snapshot.project?.name ?? snapshot.selectedQuest?.title ?? "Untitled copy"}</strong><br /><span className={styles.meta}>{snapshot.kind} · checked {new Date(snapshot.validatedAt).toLocaleString()}</span></span><span className={styles.actions}><button type="button" onClick={() => void onRefreshPinned(snapshot)}>Refresh</button><button type="button" onClick={() => void onRemovePinned(snapshot)}>Remove</button></span></li>)}</ul></section><section className={styles.panel}><h2>Local captures</h2><ul className={styles.copyList}>{captures.map((capture) => <li key={capture.requestId}><span>{capture.text}</span><span className={`${styles.badge} ${capture.status === "conflict" ? styles.conflict : styles.queued}`}>{capture.status}</span></li>)}</ul></section></>;
}
function SearchView({ query, setQuery, nodes, captures, records, onOpen }: { query: string; setQuery: (value: string) => void; nodes: LocalNode[]; captures: CaptureOutboxRecord[]; records: OfflineWorkspaceRecord[]; onOpen: (view: View) => void; }) { const needle = query.toLowerCase(); const items = records.filter((record) => JSON.stringify(record.payload).toLowerCase().includes(needle)); return <section className={styles.panel}><label>Search this device<input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title, body, person, or tag" /></label><h2>Results</h2><div className={styles.tree}>{nodes.filter((node) => `${node.title} ${node.notes}`.toLowerCase().includes(needle)).map((node) => <div key={node.id} className={styles.treeRow}><button type="button" onClick={() => onOpen(node.kind === "task" || node.kind === "project" || node.kind === "quest" || node.kind === "area" ? "tasks" : "today")}>{node.title}</button><span className={styles.meta}>{node.kind} · {node.status}</span></div>)}{items.map((record) => <div key={`${record.kind}:${record.id}`} className={styles.treeRow}><button type="button" onClick={() => onOpen(record.kind === "library" ? "library" : record.kind === "person" ? "people" : record.kind === "crew" ? "crew" : record.kind === "prompt" ? "prompts" : record.kind === "review_collection" ? "collections" : "history")}>{String(valueOf(record, "title") ?? valueOf(record, "name") ?? valueOf(record, "displayName") ?? record.id)}</button><span className={styles.meta}>{record.kind} · v{record.version}</span></div>)}{captures.filter((capture) => `${capture.text} ${capture.context}`.toLowerCase().includes(needle)).map((capture) => <div key={capture.requestId} className={styles.treeRow}><strong>{capture.text}</strong><span className={styles.meta}>scratch · {capture.status}</span></div>)}</div></section>; }
function HistoryView({ queue, records }: { queue: QueueRow[]; records: OfflineWorkspaceRecord[] }) { const runs = records.filter((record) => record.kind === "run" || record.kind === "run_event" || record.kind === "run_artifact"); return <section className={styles.panel}><h2>History</h2><p className={styles.subtle}>Replicated run history plus this device&apos;s queued intents.</p>{runs.length > 0 && <ul className={styles.copyList}>{runs.map((record) => <li key={`${record.kind}:${record.id}`}><span><strong>{record.kind}</strong> · {String(valueOf(record, "status") ?? valueOf(record, "type") ?? record.id)}</span><span className={styles.meta}>v{record.version}</span></li>)}</ul>}{queue.length > 0 && <><h3>Device intents</h3><ul className={styles.copyList}>{queue.map((item) => <li key={`${item.source}:${item.id}`}><span>{item.title}</span><span className={styles.meta}>{item.kind} · {item.status}</span></li>)}</ul></>}{!runs.length && !queue.length && <p className={styles.empty}>No replicated history or offline actions yet.</p>}</section>; }
function PeopleView({ records, onEdit, onCreate }: { records: OfflineWorkspaceRecord[]; onEdit: (record: OfflineWorkspaceRecord, changes: Record<string, unknown>) => void; onCreate: (changes: Record<string, unknown>) => void }) { const people = records.filter((record) => record.kind === "person"); const [name, setName] = useState(""); return <section className={styles.panel}><h2>People ({people.length})</h2><div className={styles.formGrid}><input aria-label="New person name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Person name" /><button type="button" disabled={!name.trim()} onClick={() => { onCreate({ displayName: name.trim(), notes: "" }); setName(""); }}>Queue person</button></div><ul className={styles.scratchList}>{people.map((record) => <li className={styles.scratchItem} key={record.id}><h3>{String(valueOf(record, "displayName") ?? record.id)}</h3><p>{String(valueOf(record, "organization") ?? "No organization")}</p><p>{String(valueOf(record, "notes") ?? "No notes")}</p><button type="button" onClick={() => onEdit(record, { displayName: window.prompt("Name", String(valueOf(record, "displayName") ?? "")) ?? String(valueOf(record, "displayName") ?? ""), notes: window.prompt("Notes", String(valueOf(record, "notes") ?? "")) ?? String(valueOf(record, "notes") ?? "") })}>Edit person</button></li>)}</ul>{!people.length && <p className={styles.empty}>No people are replicated to this device yet.</p>}</section>; }
function CollectionView({ records, onCreate }: { records: OfflineWorkspaceRecord[]; onCreate: (changes: Record<string, unknown>) => void }) { const collections = records.filter((record) => record.kind === "review_collection"); const [name, setName] = useState(""); return <section className={styles.panel}><h2>Collections ({collections.length})</h2><div className={styles.formGrid}><input aria-label="New collection name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Collection name" /><button type="button" disabled={!name.trim()} onClick={() => { onCreate({ name: name.trim() }); setName(""); }}>Queue collection</button></div><ul className={styles.scratchList}>{collections.map((record) => <li className={styles.scratchItem} key={record.id}><h3>{String(valueOf(record, "name") ?? record.id)}</h3><p>{String(valueOf(record, "status") ?? "active")} · {Array.isArray(valueOf(record, "members")) ? `${(valueOf(record, "members") as unknown[]).length} members` : "members not expanded"}</p><p className={styles.meta}>Members remain canonical; edits are queued through the connected collection workflow.</p></li>)}</ul>{!collections.length && <p className={styles.empty}>No replicated collections are available.</p>}</section>; }
function PromptView({ records, onEdit }: { records: OfflineWorkspaceRecord[]; onEdit: (record: OfflineWorkspaceRecord, changes: Record<string, unknown>) => void }) { const prompts = records.filter((record) => record.kind === "prompt"); return <section className={styles.panel}><h2>Assignment prompts ({prompts.length})</h2><p className={styles.subtle}>Editing queues a versioned prompt update. Starting a task requires a non-empty cached body.</p><ul className={styles.scratchList}>{prompts.map((record) => <li className={styles.scratchItem} key={record.id}><h3>{String(valueOf(record, "key") ?? record.id)}</h3><p>{typeof valueOf(record, "body") === "string" && valueOf(record, "body") ? String(valueOf(record, "body")) : "Prompt body is not cached on this device."}</p><button type="button" onClick={() => { const body = window.prompt("Prompt body", String(valueOf(record, "body") ?? "")); if (body?.trim()) onEdit(record, { body: body.trim() }); }}>Edit prompt</button></li>)}</ul>{!prompts.length && <p className={styles.empty}>No prompt records are replicated.</p>}</section>; }
function CrewView({ records }: { records: OfflineWorkspaceRecord[] }) { const crew = records.filter((record) => record.kind === "crew"); return <section className={styles.panel}><h2>Crew profiles ({crew.length})</h2><p className={styles.subtle}>Read-only profile copies. Availability and permissions are validated by the server at start.</p><ul className={styles.scratchList}>{crew.map((record) => <li className={styles.scratchItem} key={record.id}><h3>{String(valueOf(record, "name") ?? record.id)}</h3><p>{String(valueOf(record, "role") ?? "Companion")} · {valueOf(record, "enabled") === true ? "Enabled" : "Disabled"}</p><p>{String(valueOf(record, "purpose") ?? "No purpose cached.")}</p><p className={styles.meta}>Specialties: {Array.isArray(valueOf(record, "specialties")) ? (valueOf(record, "specialties") as unknown[]).join(", ") || "none" : "none"}</p></li>)}</ul>{!crew.length && <p className={styles.empty}>No crew profiles are cached.</p>}</section>; }
function PlanningView({ records }: { records: OfflineWorkspaceRecord[] }) { const weeks = records.filter((record) => record.kind === "weekly_week"); return <section className={styles.panel}><h2>Planning</h2><p className={styles.subtle}>Current weekly projections can be reviewed and reordered. Recurrence materialization remains connected-only.</p><div className={styles.actions}><Link className={styles.button} href="/weekly-closeout" prefetch={false}>Weekly closeout</Link><Link className={styles.button} href="/work-session" prefetch={false}>Work session</Link><Link className={styles.button} href="/handoff" prefetch={false}>Handoff</Link><Link className={styles.button} href="/source-impact" prefetch={false}>Source impact</Link><Link className={styles.button} href="/activity" prefetch={false}>Activity</Link></div>{weeks.map((record) => <div className={styles.treeRow} key={record.id}><strong>Week {record.id}</strong><p>{JSON.stringify(valueOf(record, "items") ?? [])}</p></div>)}<div className={styles.notice}><strong>No automatic dates are created offline.</strong><p>Reconnect before confirming recurrence, templates, or external changes.</p></div></section>; }
function DeviceView({ state, queue, entries, onSync, onRetry, onCancel, onResolve }: { state: OfflineWorkspaceState; queue: QueueRow[]; entries: OfflineOutboxEntry[]; onSync: () => void; onRetry: (entry: OfflineOutboxEntry) => void; onCancel: (requestId: string) => void; onResolve: (entry: OfflineOutboxEntry) => void }) { return <><section className={styles.panel}><h2>Device status</h2><div className={styles.status}><i className={`${styles.dot} ${state.online ? styles.online : ""}`} aria-hidden="true" />{state.online ? "Connected" : "Offline"} · {state.enrolled ? "Device enrolled" : "Enrollment pending"} · {state.bootstrapped ? "Projection available" : "Projection not loaded"}</div><p className={styles.subtle}>Queued changes are intents only. Starts stay queued until the connected server validates the cached task, agent, prompt, and base version.</p><button type="button" disabled={!state.online || state.syncing} onClick={onSync}>{state.syncing ? "Syncing…" : "Sync now"}</button></section><section className={styles.queue}><h2>Queued and conflicted work ({queue.length})</h2>{queue.map((entry) => { const mutation = entries.find((candidate) => candidate.requestId === entry.id); return <div className={styles.queueRow} key={`${entry.source}:${entry.id}`}><div className={styles.queueInfo}><strong>{entry.title}</strong><small>{entry.kind} · {entry.status}{entry.error ? ` · ${entry.error}` : ""}</small></div>{mutation && <><button type="button" onClick={() => onRetry(mutation)}>Retry</button><button type="button" onClick={() => onCancel(mutation.requestId)}>Cancel</button></>}{entry.status === "conflict" && mutation && <button type="button" onClick={() => onResolve(mutation)}>Use latest + retry</button>}{entry.status === "conflict" && <Link className={styles.button} href="/" prefetch={false}>Review online</Link>}</div>; })}{!queue.length && <p className={styles.empty}>Nothing is queued on this device.</p>}</section></>; }
function UnavailableView({ message }: { message: string }) { return <section className={styles.notice}><strong>Read-only offline view</strong><p>{message}</p><Link className={styles.button} href="/" prefetch={false}>Reconnect to Momentum</Link></section>; }
function CreateDialog({ kind, title, notes, parent, nodes, onTitle, onNotes, onParent, onSave, onClose }: { kind: NodeKind; title: string; notes: string; parent: string; nodes: LocalNode[]; onTitle: (value: string) => void; onNotes: (value: string) => void; onParent: (value: string) => void; onSave: () => void; onClose: () => void; }) { const parents = nodes.filter((node) => (kind === "project" && node.kind === "area") || (kind === "quest" && node.kind === "project") || (kind === "task" && (node.kind === "project" || node.kind === "quest"))); return <div role="dialog" aria-modal="true" aria-labelledby="offline-create-heading" className={styles.notice}><h2 id="offline-create-heading">Create {kind}</h2><div className={styles.form}><label>Title<input autoFocus value={title} onChange={(e) => onTitle(e.target.value)} /></label><label>Notes<textarea value={notes} onChange={(e) => onNotes(e.target.value)} /></label>{parents.length ? <label>Parent<select value={parent} onChange={(e) => onParent(e.target.value)}><option value="">No parent</option>{parents.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label> : null}<div className={styles.actions}><button type="button" className={styles.primary} disabled={!title.trim()} onClick={onSave}>Queue create</button><button type="button" onClick={onClose}>Cancel</button></div></div></div>; }
