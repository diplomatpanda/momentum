import { scratchTag } from "../library-kinds";
import { decideDiscoverItem } from "./discover";
import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import { recordProjectEvent } from "./project-events";
import { recordQuestEvent } from "./quest-events";
import { mapQuestRow } from "./workspace-projections";
import type {
  LibraryDestinations,
  LibraryReference,
  WorkspaceLibrary,
} from "../workspace-library";

type Row = Record<string, unknown>;
type Tx = ReturnType<typeof getDb>["sql"];

function reference(row: Row): LibraryReference {
  return {
    id: String(row.id),
    title: String(row.title),
    kind: String(row.kind),
    status: String(row.status) as "active" | "archived",
  };
}

async function lockLibraryItem(tx: Tx, itemId: string) {
  const item =
    await tx`SELECT id,title,status,kind,version,body,tags FROM content_items WHERE id=${itemId} AND owner_key='local' FOR UPDATE`;
  if (!item[0]) throw new WorkspaceError("Library item not found.", 404);
  return item[0];
}

export async function getLibraryProjectOptions() {
  const { sql } = getDb();
  const rows =
    await sql`SELECT id,name AS title FROM projects WHERE state <> 'archived' ORDER BY name,id`;
  return rows.map((row) => ({ id: String(row.id), title: String(row.title) }));
}

export async function getLibraryAreaOptions() {
  const { sql } = getDb();
  const rows = await sql`
    SELECT id,name AS title FROM project_areas
    WHERE owner_key='local' AND archived_at IS NULL
    ORDER BY name,id
  `;
  return rows.map((row) => ({ id: String(row.id), title: String(row.title) }));
}

export async function recentProjectSources(
  kind: "project" | "quest",
  id: string,
) {
  const { sql } = getDb();
  return sql`WITH destination AS (
    SELECT id FROM projects WHERE owner_key='local' AND ${kind}='project' AND id=${id}
    UNION SELECT project_id FROM quests WHERE owner_key='local' AND ${kind}='quest' AND id=${id}
  ), uses AS (
    SELECT item_id,created_at FROM project_library_items WHERE project_id IN (SELECT id FROM destination)
    UNION ALL SELECT x.item_id,x.created_at FROM quest_library_items x JOIN quests q ON q.id=x.quest_id
      WHERE q.owner_key='local' AND q.project_id IN (SELECT id FROM destination)
    UNION ALL SELECT source_item_id,created_at FROM quests WHERE owner_key='local' AND project_id IN (SELECT id FROM destination)
  ) SELECT c.id,c.title,c.kind,c.status,left(c.body,240) AS excerpt,max(uses.created_at) AS last_used
    FROM uses JOIN content_items c ON c.id=uses.item_id AND c.owner_key='local' AND c.status='active'
    GROUP BY c.id ORDER BY last_used DESC,c.id LIMIT 8`;
}

export async function getWorkspaceLibrary(
  kind: "project" | "quest",
  id: string,
): Promise<WorkspaceLibrary | null> {
  const { sql } = getDb();
  if (kind === "project") {
    const exists = await sql`SELECT id FROM projects WHERE id=${id}`;
    if (!exists[0]) return null;
    const items =
      await sql`SELECT c.id,c.title,c.kind,c.status FROM project_library_items l JOIN content_items c ON c.id=l.item_id WHERE l.project_id=${id} ORDER BY c.updated_at DESC,c.id`;
    return { source: null, items: items.map(reference) };
  }
  const exists = await sql`SELECT id FROM quests WHERE id=${id}`;
  if (!exists[0]) return null;
  const [source, items] = await Promise.all([
    sql`SELECT c.id,c.title,c.kind,c.status FROM quests q JOIN content_items c ON c.id=q.source_item_id WHERE q.id=${id}`,
    sql`SELECT c.id,c.title,c.kind,c.status FROM quest_library_items l JOIN quests q ON q.id=l.quest_id JOIN content_items c ON c.id=l.item_id WHERE l.quest_id=${id} AND (q.source_item_id IS NULL OR l.item_id <> q.source_item_id) ORDER BY c.updated_at DESC,c.id`,
  ]);
  return {
    source: source[0] ? reference(source[0]) : null,
    items: items.map(reference),
  };
}

export async function getLibraryDestinations(
  itemId: string,
): Promise<LibraryDestinations | null> {
  const { sql } = getDb();
  const item = await sql`SELECT id FROM content_items WHERE id=${itemId}`;
  if (!item[0]) return null;
  const [projects, quests, collections] = await Promise.all([
    sql`SELECT p.id,p.name AS title,p.state FROM project_library_items l JOIN projects p ON p.id=l.project_id WHERE l.item_id=${itemId} ORDER BY p.updated_at DESC,p.id`,
    sql`SELECT q.id,q.title,q.source_item_id,q.archived_at,p.state AS project_state FROM quests q LEFT JOIN projects p ON p.id=q.project_id WHERE q.source_item_id=${itemId} OR EXISTS (SELECT 1 FROM quest_library_items l WHERE l.quest_id=q.id AND l.item_id=${itemId}) ORDER BY q.updated_at DESC,q.id`,
    sql`SELECT c.id,c.name AS title,c.status FROM review_collection_members m JOIN review_collections c ON c.id=m.collection_id AND c.owner_key=m.owner_key WHERE m.owner_key='local' AND m.item_id=${itemId} AND m.member_status='active' ORDER BY c.updated_at DESC,c.id`,
  ]);
  return {
    projects: projects.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      archived: row.state === "archived",
    })),
    quests: quests.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      archived: row.archived_at != null || row.project_state === "archived",
      source: String(row.source_item_id ?? "") === itemId,
    })),
    collections: collections.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      archived: row.status === "archived",
    })),
  };
}

async function lockDestination(
  tx: ReturnType<typeof getDb>["sql"],
  kind: "project" | "quest",
  id: string,
) {
  if (kind === "project") {
    const rows =
      await tx`SELECT id,state FROM projects WHERE id=${id} FOR UPDATE`;
    if (!rows[0]) throw new WorkspaceError("Project not found.", 404);
    if (rows[0].state === "archived")
      throw new WorkspaceError(
        "Restore the project before changing links.",
        409,
      );
    return { projectId: id, sourceItemId: null };
  }
  const rows =
    await tx`SELECT id,project_id,source_item_id,archived_at FROM quests WHERE id=${id} FOR UPDATE`;
  if (!rows[0]) throw new WorkspaceError("Quest not found.", 404);
  if (rows[0].archived_at != null)
    throw new WorkspaceError(
      "Restore the task before changing its Library links.",
      409,
    );
  if (rows[0].project_id) {
    const projects =
      await tx`SELECT id,state FROM projects WHERE id=${rows[0].project_id} FOR UPDATE`;
    if (projects[0]?.state === "archived")
      throw new WorkspaceError(
        "Restore the project before changing links.",
        409,
      );
  }
  return {
    projectId: rows[0].project_id ? String(rows[0].project_id) : null,
    sourceItemId: rows[0].source_item_id
      ? String(rows[0].source_item_id)
      : null,
  };
}

type WorkspaceLinkInput = {
  kind: "project" | "quest";
  destinationId: string;
  itemId: string;
  linked: boolean;
};

export async function setWorkspaceLink(input: WorkspaceLinkInput) {
  const { sql } = getDb();
  return sql.begin((tx) => setWorkspaceLinkInTransaction(tx, input));
}

export async function setWorkspaceLinkInTransaction(
  tx: ReturnType<typeof getDb>["sql"],
  input: WorkspaceLinkInput,
) {
  const item = await lockLibraryItem(tx, input.itemId);
  const destination = await lockDestination(
    tx,
    input.kind,
    input.destinationId,
  );
  if (destination.sourceItemId === input.itemId) {
    if (input.linked) return true;
    throw new WorkspaceError("The quest’s source item stays linked.", 409);
  }
  if (input.linked && item.status === "archived")
    throw new WorkspaceError(
      "Restore the Library item before linking it.",
      409,
    );
  const table =
    input.kind === "project" ? "project_library_items" : "quest_library_items";
  const column = input.kind === "project" ? "project_id" : "quest_id";
  const rows = input.linked
    ? await tx`INSERT INTO ${tx(table)} (${tx(column)}, item_id)
          VALUES (${input.destinationId}, ${input.itemId}) ON CONFLICT DO NOTHING RETURNING item_id`
    : await tx`DELETE FROM ${tx(table)}
          WHERE ${tx(column)} = ${input.destinationId} AND item_id = ${input.itemId} RETURNING item_id`;
  if (rows[0] && destination.projectId) {
    await recordProjectEvent(
      tx,
      destination.projectId,
      input.linked ? "library_linked" : "library_unlinked",
      {
        itemId: input.itemId,
        itemTitle: item.title,
        destinationKind: input.kind,
        destinationId: input.destinationId,
      },
    );
  }
  return input.linked;
}

type ConvertLibraryItemInput = {
  itemId: string;
  title: string;
  projectId?: string | null;
  expectedVersion?: number;
  markDiscoverKept?: boolean;
  passage?: string;
  scratch?: { notes: string };
};

export async function convertLibraryItemToQuest(
  input: ConvertLibraryItemInput,
) {
  const { sql } = getDb();
  return sql.begin((tx) => convertLibraryItemToQuestInTransaction(tx, input));
}

export async function convertLibraryItemToQuestInTransaction(
  tx: Tx,
  input: ConvertLibraryItemInput,
) {
  const item = await lockLibraryItem(tx, input.itemId);
  if (input.scratch && !(item.tags as string[]).includes(scratchTag))
    throw new WorkspaceError("This item is no longer in Scratch.", 409);
  if (item.kind === "Review" && !input.scratch)
    throw new WorkspaceError("Make this task from Movement Review.", 409);
  if (
    input.expectedVersion !== undefined &&
    Number(item.version) !== input.expectedVersion
  )
    throw new WorkspaceError(
      "This Library item changed. Reload Discover before acting.",
      409,
    );
  const existing =
    await tx`SELECT * FROM quests WHERE source_item_id=${input.itemId} FOR UPDATE`;
  if (input.markDiscoverKept && item.status === "active")
    await decideDiscoverItem(input.itemId, "kept", tx);
  if (existing[0]) return { quest: mapQuestRow(existing[0]), created: false };
  if (item.status === "archived")
    throw new WorkspaceError(
      "Restore the Library item before making a quest.",
      409,
    );
  if (input.passage && !String(item.body).includes(input.passage))
    throw new WorkspaceError(
      "The selected passage changed. Reopen the source and select it again.",
      409,
    );
  if (input.projectId) await lockDestination(tx, "project", input.projectId);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const rows =
    await tx`INSERT INTO quests (id,request_id,project_id,source_item_id,title,notes,created_at,updated_at) VALUES (${id},${crypto.randomUUID()},${input.projectId ?? null},${input.itemId},${input.title},${input.passage ?? input.scratch?.notes ?? ""},${now},${now}) RETURNING *`;
  if (input.projectId) {
    await recordProjectEvent(
      tx,
      input.projectId,
      "quest_converted_from_library",
      {
        questId: id,
        itemId: input.itemId,
        itemTitle: item.title,
        questTitle: input.title,
      },
    );
  } else {
    await recordQuestEvent(tx, id, "quest_created", {
      title: input.title,
      projectId: null,
    });
  }
  return { quest: mapQuestRow(rows[0]), created: true };
}
