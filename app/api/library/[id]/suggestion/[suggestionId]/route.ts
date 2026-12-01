import { readJsonBody } from "../../../../../../lib/db/http";
import { randomUUID } from "node:crypto";
import {
  isItemId,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../../lib/db/http";
import { getDb } from "../../../../../../lib/db/client";
import { setWorkspaceLinkInTransaction } from "../../../../../../lib/db/workspace-library";
import { normalizeTags, TagValidationError } from "../../../../../../lib/tags";
import { WorkspaceError } from "../../../../../../lib/workspace";

type Context = { params: Promise<{ id: string; suggestionId: string }> };
export const dynamic = "force-dynamic";

function conflict(message: string): never {
  throw new WorkspaceError(message, 409);
}

export async function POST(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id, suggestionId } = await context.params;
  if (!isItemId(id) || !isItemId(suggestionId))
    return Response.json({ error: "Suggestion not found." }, { status: 404 });
  const json = await readJsonBody(request);
  if (json instanceof Response) return json;
  const payload = json as Record<string, unknown> | null;
  const action = payload?.action;
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    !["apply", "dismiss", "cancel", "reject-option", "undo"].includes(
      String(action),
    )
  )
    return Response.json(
      { error: "Provide requestId and an apply, dismiss or cancel action." },
      { status: 400 },
    );
  try {
    const { sql } = getDb();
    const result = await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${String(payload.requestId)},131))`;
      const [item] =
        await tx`SELECT id,title,body,tags,status,version FROM content_items WHERE id=${id} AND owner_key='local' FOR UPDATE`;
      if (!item) conflict("Library item not found.");
      const [pointer] =
        await tx`SELECT id,run_id,item_version,status,version,suggestion_json FROM library_suggestions WHERE id=${suggestionId} AND content_item_id=${id} AND owner_key='local'`;
      if (!pointer) conflict("Suggestion not found.");
      const [replay] =
        await tx`SELECT run_id,payload FROM run_events WHERE request_id=${String(payload.requestId)}`;
      if (replay) {
        if (
          String(replay.run_id) !== String(pointer.run_id) ||
          (replay.payload as { action?: string }).action !== action
        )
          conflict("This request ID belongs to another suggestion.");
        return replay.payload;
      }
      const [run] =
        await tx`SELECT id,status,review_state,version,cancellation_requested_at FROM agent_runs WHERE id=${pointer.run_id} AND owner_key='local' FOR UPDATE`;
      const [suggestion] =
        await tx`SELECT id,run_id,item_version,status,version,suggestion_json,project_candidates FROM library_suggestions WHERE id=${suggestionId} AND content_item_id=${id} AND owner_key='local' FOR UPDATE`;
      if (!run || !suggestion) conflict("Suggestion not found.");
      if (action === "undo") {
        if (
          suggestion.status !== "applied" ||
          Number(suggestion.version) !== payload.suggestionVersion
        )
          conflict("This batch has already changed.");
        const [entry] =
          await tx`SELECT id,payload FROM run_events WHERE run_id=${run.id} AND type='suggestion_applied' ORDER BY sequence DESC LIMIT 1`;
        const receipt = entry?.payload;
        if (
          !receipt ||
          !Array.isArray(receipt.beforeTags) ||
          Number(item.version) !== receipt.appliedItemVersion ||
          item.status !== "active"
        )
          conflict("This item changed after the batch.");
        for (const projectId of receipt.projectIds) {
          const [link] =
            await tx`SELECT 1 FROM project_library_items WHERE project_id=${projectId} AND item_id=${id} AND created_at=(SELECT created_at FROM run_events WHERE id=${entry.id}) FOR UPDATE`;
          if (!link) conflict("A project link changed after the batch.");
          await setWorkspaceLinkInTransaction(tx, {
            kind: "project",
            destinationId: projectId,
            itemId: id,
            linked: false,
          });
        }
        await tx`UPDATE content_items SET tags=${tx.array(receipt.beforeTags)}::text[],version=version+1,updated_at=now() WHERE id=${id}`;
        await tx`UPDATE library_suggestions SET status='dismissed',version=version+1,updated_at=now() WHERE id=${suggestionId}`;
        await tx`UPDATE agent_runs SET review_state='discarded',version=version+1,updated_at=now() WHERE id=${run.id}`;
        const event = { action, suggestionId, itemId: id };
        await tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id) SELECT ${randomUUID()},${run.id},COALESCE(MAX(sequence),0)+1,'suggestion_undone',${JSON.stringify(event)}::text::jsonb,${String(payload.requestId)} FROM run_events WHERE run_id=${run.id}`;
        return event;
      }
      if (action === "cancel") {
        if (
          !["queued", "running", "awaiting_approval"].includes(
            String(run.status),
          )
        )
          conflict("This suggestion is no longer running.");
        await tx`UPDATE agent_runs SET cancellation_requested_at=COALESCE(cancellation_requested_at,now()),next_step_at=now(),updated_at=now(),version=version+1 WHERE id=${run.id}`;
        const event = { action: "cancel", runId: String(run.id) };
        await tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id) SELECT ${randomUUID()},${run.id},COALESCE(MAX(sequence),0)+1,'suggestion_cancel_requested',${JSON.stringify(event)}::text::jsonb,${String(payload.requestId)} FROM run_events WHERE run_id=${run.id}`;
        return event;
      }
      if (String(item.status) !== "active")
        conflict("Restore this Library item before applying a suggestion.");
      if (Number(suggestion.version) !== Number(payload.suggestionVersion))
        conflict("This suggestion changed. Refresh before deciding.");
      if (
        String(run.status) !== "completed" ||
        String(run.review_state) !== "pending" ||
        String(suggestion.status) !== "pending"
      )
        conflict("This suggestion is no longer awaiting review.");
      if (action === "reject-option") {
        if (Number(item.version) !== Number(suggestion.item_version))
          conflict("This item changed. Refresh before deciding.");
        const key =
          typeof payload.optionKey === "string" ? payload.optionKey : "";
        const proposal = suggestion.suggestion_json;
        if (
          !proposal ||
          !(
            proposal.tags?.some(
              (t: { label: string }) => "tag:" + t.label === key,
            ) ||
            proposal.projects?.some(
              (p: { projectId: string }) => "project:" + p.projectId === key,
            )
          )
        )
          conflict("Choose an option in this suggestion.");
        const event = {
          action,
          optionKey: key,
          reason:
            typeof payload.reason === "string"
              ? payload.reason.trim().slice(0, 500)
              : "",
          suggestionId,
        };
        await tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id) SELECT ${randomUUID()},${run.id},COALESCE(MAX(sequence),0)+1,'suggestion_option_rejected',${JSON.stringify(event)}::text::jsonb,${String(payload.requestId)} FROM run_events WHERE run_id=${run.id}`;
        return event;
      }
      if (action === "dismiss") {
        await tx`UPDATE library_suggestions SET status='dismissed',version=version+1,updated_at=now() WHERE id=${suggestion.id}`;
        await tx`UPDATE agent_runs SET review_state='discarded',updated_at=now(),version=version+1 WHERE id=${run.id}`;
        const event = {
          action: "dismiss",
          suggestionId: String(suggestion.id),
        };
        await tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id) SELECT ${randomUUID()},${run.id},COALESCE(MAX(sequence),0)+1,'suggestion_dismissed',${JSON.stringify(event)}::text::jsonb,${String(payload.requestId)} FROM run_events WHERE run_id=${run.id}`;
        return event;
      }
      if (payload.confirmed !== true)
        conflict("Confirm this exact suggestion before applying it.");
      if (
        Number(item.version) !== Number(payload.itemVersion) ||
        Number(suggestion.item_version) !== Number(payload.itemVersion)
      )
        conflict(
          "The Library item changed. Dismiss this suggestion and request another.",
        );
      const selectedTags = normalizeTags(payload.selectedTags);
      if (
        !Array.isArray(payload.selectedProjectIds) ||
        !payload.selectedProjectIds.every(isItemId)
      )
        conflict("Choose project links from the suggestion.");
      const selectedProjectIds = [
        ...new Set(payload.selectedProjectIds as string[]),
      ].sort();
      if (selectedTags.length === 0 && selectedProjectIds.length === 0)
        conflict("Select at least one tag or project link.");
      const selectedKeys = [
        ...selectedTags.map((tag) => "tag:" + tag),
        ...selectedProjectIds.map((projectId) => "project:" + projectId),
      ];
      const previousRejection =
        await tx`SELECT 1 FROM run_events e JOIN library_suggestions s ON s.run_id=e.run_id
        WHERE s.owner_key='local' AND s.content_item_id=${id} AND s.item_version=${Number(item.version)}
        AND e.type='suggestion_option_rejected' AND e.payload->>'optionKey'=ANY(${tx.array(selectedKeys)}::text[]) LIMIT 1`;
      if (previousRejection.length)
        conflict(
          "One of these suggestions was rejected. Refresh before applying.",
        );
      const structured = suggestion.suggestion_json as {
        tags?: { label?: unknown }[];
        projects?: { projectId?: unknown }[];
      } | null;
      const suggestedTags = new Set(
        (structured?.tags ?? []).map((tag) =>
          typeof tag.label === "string" ? tag.label : "",
        ),
      );
      if (selectedTags.some((tag) => !suggestedTags.has(tag)))
        conflict("Choose tags from the validated suggestion.");
      const candidates = Array.isArray(suggestion.project_candidates)
        ? (suggestion.project_candidates as { id: string; name: string }[])
        : [];
      const candidateIds = new Set(candidates.map((candidate) => candidate.id));
      const suggestedProjects = new Set(
        (structured?.projects ?? []).map((project) =>
          typeof project.projectId === "string" ? project.projectId : "",
        ),
      );
      if (
        selectedProjectIds.some(
          (projectId) =>
            !candidateIds.has(projectId) || !suggestedProjects.has(projectId),
        )
      )
        conflict("Choose projects from the validated suggestion.");
      if (selectedProjectIds.length > 5)
        conflict("Apply no more than five project connections at once.");
      const projects = selectedProjectIds.length
        ? await tx`SELECT id,name,state FROM projects WHERE id=ANY(${tx.array(selectedProjectIds, 2950)}::uuid[]) AND owner_key='local' ORDER BY id FOR UPDATE`
        : [];
      if (
        projects.length !== selectedProjectIds.length ||
        projects.some(
          (project) =>
            project.state !== "active" ||
            project.name !==
              candidates.find(({ id }) => id === project.id)?.name,
        )
      )
        conflict("A selected project is no longer active.");
      const linked = selectedProjectIds.length
        ? await tx`SELECT project_id FROM project_library_items WHERE item_id=${id} AND project_id=ANY(${tx.array(selectedProjectIds, 2950)}::uuid[])`
        : [];
      if (linked.length)
        conflict("A selected project is already linked to this item.");
      const currentTags = Array.isArray(item.tags)
        ? item.tags.filter((tag): tag is string => typeof tag === "string")
        : [];
      const nextTags = normalizeTags([...currentTags, ...selectedTags]);
      await tx`UPDATE content_items SET tags=${tx.array(nextTags)}::text[],version=version+1,updated_at=now() WHERE id=${id} AND version=${Number(item.version)}`;
      for (const projectId of selectedProjectIds)
        await setWorkspaceLinkInTransaction(tx, {
          kind: "project",
          destinationId: projectId,
          itemId: id,
          linked: true,
        });
      await tx`UPDATE library_suggestions SET status='applied',version=version+1,updated_at=now() WHERE id=${suggestion.id}`;
      await tx`UPDATE agent_runs SET review_state='accepted',updated_at=now(),version=version+1 WHERE id=${run.id}`;
      const event = {
        action: "apply",
        suggestionId: String(suggestion.id),
        itemId: id,
        beforeTags: currentTags,
        appliedItemVersion: Number(item.version) + 1,
        tags: selectedTags,
        projectIds: selectedProjectIds,
      };
      await tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id) SELECT ${randomUUID()},${run.id},COALESCE(MAX(sequence),0)+1,'suggestion_applied',${JSON.stringify(event)}::text::jsonb,${String(payload.requestId)} FROM run_events WHERE run_id=${run.id}`;
      return event;
    });
    return Response.json({ result }, { status: 200 });
  } catch (error) {
    if (error instanceof TagValidationError)
      return Response.json({ error: error.message }, { status: 400 });
    return workspaceMutationError(error);
  }
}
