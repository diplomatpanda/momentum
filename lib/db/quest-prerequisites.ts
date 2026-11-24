import { getDb } from "./client";
import { recordProjectEvent } from "./project-events";
import { WorkspaceError, type QuestPrerequisite } from "../workspace";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

export type QuestPrerequisiteEdge = QuestPrerequisite & {
  removedAt: string | null;
  removeRequestId: string | null;
};

const date = (value: unknown) =>
  value instanceof Date ? value.toISOString() : String(value);

function edge(row: Row): QuestPrerequisiteEdge {
  return {
    id: String(row.id),
    questId: String(row.quest_id),
    prerequisiteQuestId: String(row.prerequisite_quest_id),
    prerequisiteTitle: String(row.prerequisite_title),
    prerequisiteStatus: String(
      row.prerequisite_status,
    ) as QuestPrerequisite["prerequisiteStatus"],
    version: Number(row.version),
    createdAt: date(row.created_at),
    removedAt: row.removed_at ? date(row.removed_at) : null,
    removeRequestId: row.remove_request_id
      ? String(row.remove_request_id)
      : null,
  };
}

const edgeSelect = (tx: Tx) => tx`
  SELECT qp.id,qp.project_id,qp.quest_id,qp.prerequisite_quest_id,qp.version,qp.created_at,
         qp.removed_at,qp.remove_request_id,
         p.title AS prerequisite_title,p.status AS prerequisite_status
  FROM quest_prerequisites qp
  JOIN quests p ON p.id=qp.prerequisite_quest_id AND p.owner_key='local'
`;

export async function readQuestPrerequisites(
  tx: Tx,
  questIds?: string[],
): Promise<QuestPrerequisiteEdge[]> {
  if (questIds && questIds.length === 0) return [];
  const filter = questIds
    ? tx`AND qp.quest_id = ANY(${tx.array(questIds, 2950)}::uuid[])`
    : tx``;
  const rows = await tx`${edgeSelect(tx)}
    WHERE qp.owner_key='local' AND qp.removed_at IS NULL ${filter}
    ORDER BY qp.quest_id, p.title, p.id`;
  return rows.map(edge);
}

export async function getQuestPrerequisiteView(questId: string) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [quest] = await tx`
      SELECT id FROM quests WHERE id=${questId} AND owner_key='local'
    `;
    if (!quest) return null;
    const prerequisites = await readQuestPrerequisites(tx, [questId]);
    return {
      questId,
      prerequisites,
      prerequisiteBlocked: prerequisites.some(
        (item) => item.prerequisiteStatus !== "done",
      ),
    };
  });
}

export async function hasIncompletePrerequisites(tx: Tx, questId: string) {
  const [row] = await tx`
    SELECT EXISTS (
      SELECT 1
      FROM quest_prerequisites qp
      JOIN quests p ON p.id=qp.prerequisite_quest_id AND p.owner_key='local'
      WHERE qp.owner_key='local' AND qp.quest_id=${questId}
        AND qp.removed_at IS NULL AND p.status <> 'done'
    ) AS blocked
  `;
  return row?.blocked === true;
}

export async function lockQuestEndpoints(tx: Tx, ids: string[]) {
  const locked = new Map<string, Row>();
  for (const id of [...new Set(ids)].sort()) {
    const rows = await tx`
      SELECT id,project_id,title,status FROM quests
      WHERE id=${id} AND owner_key='local' FOR UPDATE
    `;
    if (!rows[0]) throw new WorkspaceError("Quest not found.", 404);
    locked.set(id, rows[0]);
  }
  return locked;
}

async function lockProject(tx: Tx, projectId: string) {
  const [project] = await tx`
    SELECT id,state FROM projects WHERE id=${projectId} AND owner_key='local' FOR UPDATE
  `;
  if (!project) throw new WorkspaceError("Project not found.", 404);
  if (project.state === "archived")
    throw new WorkspaceError(
      "Restore the project before editing prerequisite links.",
      409,
    );
  return project;
}

/** Serialize all quest graph writes for each involved project. */
export async function lockQuestGraph(tx: Tx, projectIds: string[]) {
  for (const projectId of [...new Set(projectIds)].sort())
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${projectId},913))`;
}

function projectForEndpoints(locked: Map<string, Row>, ids: string[]) {
  const projectIds = ids.map((id) =>
    locked.get(id)?.project_id ? String(locked.get(id)?.project_id) : null,
  );
  if (projectIds.some((id) => !id) || new Set(projectIds).size !== 1)
    throw new WorkspaceError(
      "Prerequisites must link quests in the same project.",
      409,
    );
  return projectIds[0] as string;
}

async function existingRequest(tx: Tx, requestId: string) {
  const rows = await tx`${edgeSelect(tx)}
    WHERE qp.owner_key='local' AND qp.request_id=${requestId}`;
  return rows[0] ? edge(rows[0]) : null;
}

export async function addQuestPrerequisiteTx(
  tx: Tx,
  input: {
    questId: string;
    prerequisiteQuestId: string;
    requestId: string;
  },
) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
  const replay = await existingRequest(tx, input.requestId);
  if (replay) {
    if (
      replay.questId !== input.questId ||
      replay.prerequisiteQuestId !== input.prerequisiteQuestId
    )
      throw new WorkspaceError(
        "This request ID belongs to another prerequisite link.",
        409,
      );
    return { edge: replay, created: false as const };
  }
  if (input.questId === input.prerequisiteQuestId)
    throw new WorkspaceError("A quest cannot depend on itself.", 409);

  const endpoints = await tx`
      SELECT id,project_id FROM quests
      WHERE id = ANY(${tx.array(
        [input.questId, input.prerequisiteQuestId],
        2950,
      )}::uuid[]) AND owner_key='local'
    `;
  const endpointProjects = endpoints.map((row) =>
    row.project_id ? String(row.project_id) : null,
  );
  if (endpoints.length !== 2) throw new WorkspaceError("Quest not found.", 404);
  if (
    endpointProjects.some((value) => !value) ||
    new Set(endpointProjects).size !== 1
  )
    throw new WorkspaceError(
      "Prerequisites must link quests in the same project.",
      409,
    );
  await lockQuestGraph(tx, [endpointProjects[0] as string]);

  const locked = await lockQuestEndpoints(tx, [
    input.questId,
    input.prerequisiteQuestId,
  ]);
  const projectId = projectForEndpoints(locked, [
    input.questId,
    input.prerequisiteQuestId,
  ]);
  await lockProject(tx, projectId);

  // Recheck after the project lock so a concurrent request ID or pair
  // replay observes the same serialized project state.
  const lockedReplay = await existingRequest(tx, input.requestId);
  if (lockedReplay) {
    if (
      lockedReplay.questId !== input.questId ||
      lockedReplay.prerequisiteQuestId !== input.prerequisiteQuestId
    )
      throw new WorkspaceError(
        "This request ID belongs to another prerequisite link.",
        409,
      );
    return { edge: lockedReplay, created: false as const };
  }
  const [pair] = await tx`${edgeSelect(tx)}
      WHERE qp.owner_key='local' AND qp.quest_id=${input.questId}
        AND qp.prerequisite_quest_id=${input.prerequisiteQuestId}
        AND qp.removed_at IS NULL FOR UPDATE`;
  if (pair) return { edge: edge(pair), created: false as const };

  const cycle = await tx`
      WITH RECURSIVE reachable(id) AS (
        SELECT ${input.prerequisiteQuestId}::uuid
        UNION
        SELECT qp.prerequisite_quest_id
        FROM quest_prerequisites qp
        JOIN reachable r ON r.id=qp.quest_id
        WHERE qp.owner_key='local' AND qp.project_id=${projectId}
          AND qp.removed_at IS NULL
      )
      SELECT 1 FROM reachable WHERE id=${input.questId}::uuid LIMIT 1
    `;
  if (cycle.length)
    throw new WorkspaceError("This prerequisite would create a cycle.", 409);

  const inserted = await tx`
      INSERT INTO quest_prerequisites
        (id,owner_key,request_id,project_id,quest_id,prerequisite_quest_id,created_at)
      VALUES
        (${crypto.randomUUID()},'local',${input.requestId},${projectId},
         ${input.questId},${input.prerequisiteQuestId},now())
      RETURNING id
    `;
  const [created] = await tx`${edgeSelect(tx)}
      WHERE qp.id=${inserted[0].id}`;
  await recordProjectEvent(tx, projectId, "quest_prerequisite_added", {
    edgeId: inserted[0].id,
    questId: input.questId,
    prerequisiteQuestId: input.prerequisiteQuestId,
    title: locked.get(input.questId)?.title,
    prerequisiteTitle: locked.get(input.prerequisiteQuestId)?.title,
  });
  return { edge: edge(created), created: true as const };
}

export async function addQuestPrerequisite(input: {
  questId: string;
  prerequisiteQuestId: string;
  requestId: string;
}) {
  const { sql } = getDb();
  return sql.begin("isolation level read committed", (tx) =>
    addQuestPrerequisiteTx(tx, input),
  );
}

export async function removeQuestPrerequisiteTx(
  tx: Tx,
  input: {
    questId: string;
    edgeId: string;
    version: number;
    requestId: string;
  },
) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
  const [requestReplay] = await tx`${edgeSelect(tx)}
      WHERE qp.remove_request_id=${input.requestId}`;
  if (requestReplay) {
    if (
      requestReplay.quest_id !== input.questId ||
      requestReplay.id !== input.edgeId ||
      Number(requestReplay.version) !== input.version + 1
    )
      throw new WorkspaceError("This request ID belongs to another link.", 409);
    return { edge: edge(requestReplay), removed: false as const };
  }
  const [candidate] = await tx`${edgeSelect(tx)}
      WHERE qp.id=${input.edgeId} AND qp.owner_key='local'`;
  if (!candidate || candidate.quest_id !== input.questId)
    throw new WorkspaceError("Prerequisite link not found.", 404);

  if (candidate.removed_at) {
    const [replacement] = await tx`${edgeSelect(tx)}
        WHERE qp.quest_id=${candidate.quest_id}
          AND qp.prerequisite_quest_id=${candidate.prerequisite_quest_id}
          AND qp.removed_at IS NULL`;
    if (replacement)
      throw new WorkspaceError(
        "This prerequisite link was replaced. Refresh before removing it.",
        409,
      );
    return { edge: edge(candidate), removed: false as const };
  }

  const projectId = candidate.project_id ? String(candidate.project_id) : null;
  if (!projectId)
    throw new WorkspaceError("Prerequisite project not found.", 409);
  await lockQuestGraph(tx, [projectId]);
  const locked = await lockQuestEndpoints(tx, [
    String(candidate.quest_id),
    String(candidate.prerequisite_quest_id),
  ]);
  const lockedProjectId = projectForEndpoints(locked, [
    String(candidate.quest_id),
    String(candidate.prerequisite_quest_id),
  ]);
  if (lockedProjectId !== projectId)
    throw new WorkspaceError(
      "Prerequisite project changed. Refresh and retry.",
      409,
    );
  await lockProject(tx, lockedProjectId);
  const [current] = await tx`${edgeSelect(tx)}
      WHERE qp.id=${input.edgeId} AND qp.owner_key='local' FOR UPDATE`;
  if (!current) throw new WorkspaceError("Prerequisite link not found.", 404);
  if (current.removed_at)
    return { edge: edge(current), removed: false as const };
  if (Number(current.version) !== input.version)
    throw new WorkspaceError(
      "This prerequisite link changed. Refresh before removing it.",
      409,
    );
  const [removed] = await tx`
      UPDATE quest_prerequisites
      SET removed_at=now(), remove_request_id=${input.requestId}, version=version+1
      WHERE id=${input.edgeId} AND version=${input.version} AND removed_at IS NULL
      RETURNING id
    `;
  if (!removed)
    throw new WorkspaceError(
      "This prerequisite link changed. Refresh before removing it.",
      409,
    );
  const [result] = await tx`${edgeSelect(tx)} WHERE qp.id=${input.edgeId}`;
  await recordProjectEvent(tx, lockedProjectId, "quest_prerequisite_removed", {
    edgeId: input.edgeId,
    questId: input.questId,
    prerequisiteQuestId: current.prerequisite_quest_id,
    title: locked.get(input.questId)?.title,
    prerequisiteTitle: locked.get(String(current.prerequisite_quest_id))?.title,
  });
  return { edge: edge(result), removed: true as const };
}

export async function removeQuestPrerequisite(input: {
  questId: string;
  edgeId: string;
  version: number;
  requestId: string;
}) {
  const { sql } = getDb();
  return sql.begin("isolation level read committed", (tx) =>
    removeQuestPrerequisiteTx(tx, input),
  );
}
