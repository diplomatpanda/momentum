import { readJsonBody } from "../../../../../lib/db/http";
import { createHash } from "node:crypto";
import { OPENCODE_GO_MODEL } from "../../../../../lib/harness";
import {
  isItemId,
  libraryUnavailable,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";
import { getDb } from "../../../../../lib/db/client";
import { getHarnessAvailability } from "../../../../../lib/db/harnesses";
import { requireRunQueueSlot } from "../../../../../lib/db/run-admission";
import { allowsHarnessCapability } from "../../../../../lib/agent-policy";
import {
  SUGGESTION_BODY_LIMIT,
  SUGGESTION_NOTE_LIMIT,
} from "../../../../../lib/library-suggestion";
import { WorkspaceError } from "../../../../../lib/workspace";
import { getWorkflowPrompt } from "../../../../../lib/db/prompts";
import { workflowPromptKeyForRun } from "../../../../../lib/prompt-template";

type Context = { params: Promise<{ id: string }> };
export const dynamic = "force-dynamic";

const uuid = (value: unknown) => isItemId(value);
function conflict(message: string): never {
  throw new WorkspaceError(message, 409);
}

export async function GET(_: Request, context: Context) {
  const { id } = await context.params;
  if (!uuid(id))
    return Response.json({ error: "Library item not found." }, { status: 404 });
  try {
    const { sql } = getDb();
    const [item] = await sql`
      SELECT id,title,body,tags,user_comment,version,status,kind,original_url FROM content_items
      WHERE id=${id} AND owner_key='local' AND kind <> 'Review'
    `;
    if (!item)
      return Response.json(
        { error: "Library item not found." },
        { status: 404 },
      );
    const rejected =
      await sql`SELECT DISTINCT e.payload->>'optionKey' AS key FROM run_events e
      JOIN library_suggestions s ON s.run_id=e.run_id WHERE s.owner_key='local' AND s.content_item_id=${id}
      AND s.item_version=${Number(item.version)} AND e.type='suggestion_option_rejected'`;
    const [preview] = await sql`
      SELECT item_id,source_url,final_url,title,excerpt,status,content_sha256,fetched_at
      FROM library_item_previews WHERE item_id=${id}
    `;
    const candidates = await sql`
      SELECT p.id,p.name,p.state FROM projects p
      WHERE p.owner_key='local' AND p.state='active'
        AND NOT EXISTS (
          SELECT 1 FROM project_library_items l
          WHERE l.project_id=p.id AND l.item_id=${id}
        )
      ORDER BY p.updated_at DESC,p.name,p.id LIMIT 25
    `;
    const suggestions = await sql`
      SELECT s.id,s.run_id,s.item_version,s.status,s.body,s.suggestion_json,s.version,s.project_candidates,s.model,s.generated_at,s.created_at,r.status AS run_status,r.error_message
      FROM library_suggestions s JOIN agent_runs r ON r.id=s.run_id
      WHERE s.content_item_id=${id} AND s.owner_key='local'
      ORDER BY created_at DESC LIMIT 5
    `;
    const { workerAvailable, harnesses } = await getHarnessAvailability(sql);
    const harness = harnesses.find(
      ({ id: harnessId }) => harnessId === "opencode-go",
    );
    const agents = await sql`
      SELECT a.id,a.name,a.role,a.instructions,a.specialties,a.version,
        ARRAY(SELECT g.capability_id FROM agent_grants g
          WHERE g.agent_id=a.id AND g.enabled ORDER BY g.capability_id) AS capabilities
      FROM agents a WHERE a.owner_key='local' AND a.template_id <> 'movement' AND a.enabled
      ORDER BY a.name,a.id
    `;
    return Response.json(
      {
        rejected: rejected.map((row) => row.key),
        item: {
          tags: item.tags,
          id: String(item.id),
          title: String(item.title),
          body: String(item.body).slice(0, SUGGESTION_BODY_LIMIT),
          bodyTruncated: String(item.body).length > SUGGESTION_BODY_LIMIT,
          note: item.user_comment
            ? String(item.user_comment).slice(0, SUGGESTION_NOTE_LIMIT)
            : null,
          noteTruncated: item.user_comment
            ? String(item.user_comment).length > SUGGESTION_NOTE_LIMIT
            : false,
          version: Number(item.version),
          status: String(item.status),
          kind: String(item.kind),
          originalUrl: item.original_url ? String(item.original_url) : null,
        },
        preview: preview
          ? {
              status: String(preview.status),
              sourceUrl: String(preview.source_url),
              finalUrl: preview.final_url ? String(preview.final_url) : null,
              title: preview.title ? String(preview.title) : null,
              excerpt: preview.excerpt ? String(preview.excerpt) : null,
              contentSha256: preview.content_sha256
                ? String(preview.content_sha256)
                : null,
              fetchedAt: preview.fetched_at
                ? new Date(String(preview.fetched_at)).toISOString()
                : null,
            }
          : null,
        candidates: candidates.map((candidate) => ({
          id: String(candidate.id),
          name: String(candidate.name),
          state: String(candidate.state),
        })),
        agents: agents
          .filter((agent) => {
            const capabilities = agent.capabilities as string[];
            return (
              capabilities.includes("read_library") &&
              capabilities.includes("write_draft")
            );
          })
          .map((agent) => ({
            id: String(agent.id),
            name: String(agent.name),
            role: String(agent.role),
            instructions: String(agent.instructions),
            specialties: agent.specialties,
            version: Number(agent.version),
            capabilityIds: agent.capabilities,
          })),
        harness: harness
          ? {
              id: harness.id,
              name: harness.name,
              available: harness.available,
              model: harness.model ?? OPENCODE_GO_MODEL,
              reason: harness.reason,
            }
          : {
              id: "opencode-go",
              name: "OpenCode Go",
              available: false,
              model: OPENCODE_GO_MODEL,
              reason: "OpenCode Go is not configured.",
            },
        workerAvailable,
        suggestions: suggestions.map((suggestion) => ({
          id: String(suggestion.id),
          runId: String(suggestion.run_id),
          itemVersion: Number(suggestion.item_version),
          status:
            suggestion.status === "pending" &&
            suggestion.run_status === "completed"
              ? "completed"
              : [
                    "queued",
                    "running",
                    "cancelled",
                    "blocked",
                    "failed",
                  ].includes(String(suggestion.run_status))
                ? String(suggestion.run_status)
                : String(suggestion.status),
          body: suggestion.body ? String(suggestion.body) : null,
          error: suggestion.error_message
            ? String(suggestion.error_message)
            : null,
          structured: suggestion.suggestion_json,
          version: Number(suggestion.version),
          projectCandidates: suggestion.project_candidates,
          model: suggestion.model ? String(suggestion.model) : null,
          generatedAt: suggestion.generated_at
            ? new Date(String(suggestion.generated_at)).toISOString()
            : null,
          createdAt: new Date(String(suggestion.created_at)).toISOString(),
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}

export async function POST(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!uuid(id))
    return Response.json({ error: "Library item not found." }, { status: 404 });
  const json = await readJsonBody(request);
  if (json instanceof Response) return json;
  const payload = json as Record<string, unknown> | null;
  if (
    !payload ||
    !uuid(payload.requestId) ||
    !Number.isSafeInteger(payload.itemVersion) ||
    !uuid(payload.agentId) ||
    !Number.isSafeInteger(payload.agentVersion) ||
    payload.confirmed !== true ||
    (payload.includeNote !== undefined &&
      typeof payload.includeNote !== "boolean") ||
    !Array.isArray(payload.candidateSnapshot) ||
    payload.candidateSnapshot.length > 25 ||
    (payload.previewSelection !== undefined &&
      (!Array.isArray(payload.previewSelection) ||
        payload.previewSelection.length > 1))
  )
    return Response.json(
      { error: "Provide requestId, itemVersion and agentId." },
      { status: 400 },
    );
  const agentId = String(payload.agentId);
  const confirmedCandidates = payload.candidateSnapshot;
  const confirmation = createHash("sha256")
    .update(
      JSON.stringify([
        id,
        payload.itemVersion,
        agentId,
        payload.agentVersion,
        payload.candidateSnapshot,
        payload.previewSelection ?? [],
        payload.includeNote === true,
      ]),
    )
    .digest("hex");
  try {
    const { sql } = getDb();
    const result = await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${String(payload.requestId)},131))`;
      const [replay] = await tx`SELECT id,run_kind,content_item_id,scope
        FROM agent_runs WHERE request_id=${String(payload.requestId)} AND owner_key='local'`;
      if (replay) {
        if (
          replay.run_kind !== "library_enrichment" ||
          replay.content_item_id !== id ||
          (replay.scope as { confirmation?: string }).confirmation !==
            confirmation
        )
          conflict("This request ID belongs to another confirmation.");
        return { id: String(replay.id), created: false };
      }
      const [item] =
        await tx`SELECT id,title,body,user_comment,version,status FROM content_items WHERE id=${id} AND owner_key='local' AND kind <> 'Review' FOR UPDATE`;
      if (!item) conflict("Library item not found.");
      if (String(item.status) !== "active")
        conflict("Restore this Library item before enriching it.");
      if (Number(item.version) !== Number(payload.itemVersion))
        conflict("The Library item changed. Refresh the suggestion preview.");
      const [agent] =
        await tx`SELECT id,name,role,instructions,specialties,version,enabled FROM agents WHERE id=${agentId} AND owner_key='local' AND template_id <> 'movement' FOR UPDATE`;
      if (
        !agent?.enabled ||
        Number(agent.version) !== Number(payload.agentVersion)
      )
        conflict("The selected companion changed or is unavailable.");
      const grants =
        await tx`SELECT capability_id FROM agent_grants WHERE agent_id=${agentId} AND enabled`;
      const granted = grants.map((grant) => String(grant.capability_id));
      if (
        !allowsHarnessCapability(
          "read_library",
          granted,
          ["read_library"],
          ["read_library", "write_draft"],
        ) ||
        !allowsHarnessCapability(
          "write_draft",
          granted,
          ["write_draft"],
          ["read_library", "write_draft"],
        )
      )
        conflict(
          "The selected companion needs both Library read and draft permissions.",
        );
      const { harnesses } = await getHarnessAvailability(tx);
      const harness = harnesses.find(
        ({ id: harnessId }) => harnessId === "opencode-go",
      );
      if (!harness?.available || harness.model !== OPENCODE_GO_MODEL)
        conflict("OpenCode Go DeepSeek is unavailable.");
      const [open] =
        await tx`SELECT id FROM agent_runs WHERE content_item_id=${id} AND run_kind='library_enrichment' AND (status IN ('queued','running','awaiting_approval') OR (status='completed' AND review_state='pending'))`;
      if (open) conflict("Review or cancel the existing suggestion first.");
      const candidates =
        await tx`SELECT p.id,p.name,p.state FROM projects p WHERE p.owner_key='local' AND p.state='active' AND NOT EXISTS (SELECT 1 FROM project_library_items l WHERE l.project_id=p.id AND l.item_id=${id}) ORDER BY p.updated_at DESC,p.name,p.id LIMIT 25`;
      const candidateSnapshot = Array.isArray(payload.candidateSnapshot)
        ? payload.candidateSnapshot.filter(
            (value): value is { id: string; name: string; state: string } =>
              Boolean(value) &&
              typeof value === "object" &&
              uuid((value as Record<string, unknown>).id) &&
              typeof (value as Record<string, unknown>).name === "string" &&
              typeof (value as Record<string, unknown>).state === "string",
          )
        : [];
      const expectedCandidates = candidates.map((candidate) => ({
        id: String(candidate.id),
        name: String(candidate.name),
        state: String(candidate.state),
      }));
      if (
        candidateSnapshot.length !== confirmedCandidates.length ||
        JSON.stringify(candidateSnapshot) !== JSON.stringify(expectedCandidates)
      )
        conflict(
          "The eligible project list changed. Refresh before requesting enrichment.",
        );
      const previewSelection = Array.isArray(payload.previewSelection)
        ? payload.previewSelection.filter(
            (value): value is { checksum: string; itemVersion?: number } =>
              Boolean(value) &&
              typeof value === "object" &&
              typeof (value as Record<string, unknown>).checksum === "string" &&
              ((value as Record<string, unknown>).itemVersion === undefined ||
                (value as Record<string, unknown>).itemVersion ===
                  Number(payload.itemVersion)),
          )
        : [];
      if (
        previewSelection.length !==
          (payload.previewSelection as unknown[] | undefined)?.length &&
        payload.previewSelection !== undefined
      )
        conflict("Select the current approved source preview only.");
      let selectedPreviews: {
        id: string;
        checksum: string;
        finalUrl: string | null;
        title: string | null;
        excerpt: string | null;
      }[] = [];
      if (previewSelection.length) {
        if (previewSelection.length !== 1)
          conflict("Select the current approved source preview only.");
        const [preview] =
          await tx`SELECT item_id,content_sha256,final_url,title,excerpt FROM library_item_previews WHERE item_id=${id} AND status='ready'`;
        selectedPreviews =
          preview &&
          previewSelection.every(
            (selection) =>
              String(preview.content_sha256) === selection.checksum,
          )
            ? [
                {
                  id,
                  checksum: previewSelection[0].checksum,
                  finalUrl: preview.final_url
                    ? String(preview.final_url)
                    : null,
                  title: preview.title ? String(preview.title) : null,
                  excerpt: preview.excerpt ? String(preview.excerpt) : null,
                },
              ]
            : [];
        if (selectedPreviews.length !== previewSelection.length)
          conflict(
            "Refresh the approved source preview before requesting enrichment.",
          );
      }
      const runId = crypto.randomUUID();
      const workflowPrompt = await getWorkflowPrompt(
        workflowPromptKeyForRun({ kind: "library_enrichment" }),
        agentId,
        tx,
      );
      const scope = {
        kind: "library_enrichment",
        confirmation,
        contentItemId: id,
        goal: "Suggest up to three useful tags and project connections for this saved Library item. Explain the evidence and uncertainty. Return a concise human-reviewable suggestion; do not claim that anything was applied.",
        questTitle: `Library enrichment: ${String(item.title)}`,
        questNotes:
          payload.includeNote && item.user_comment
            ? String(item.user_comment).slice(0, SUGGESTION_NOTE_LIMIT)
            : null,
        items: [
          {
            id,
            version: Number(item.version),
            title: String(item.title),
            body: String(item.body).slice(0, SUGGESTION_BODY_LIMIT),
          },
        ],
        capabilityIds: ["read_library", "write_draft"],
        projectCandidates: candidates.map((candidate) => ({
          id: String(candidate.id),
          name: String(candidate.name),
          state: String(candidate.state),
        })),
        companion: {
          name: String(agent.name),
          role: String(agent.role),
          instructions: String(agent.instructions),
          specialties: agent.specialties as string[],
        },
        workflowPrompt,
        ...(selectedPreviews.length
          ? {
              sourcePreviewIds: selectedPreviews.map((preview) => preview.id),
              sourcePreviewChecksums: selectedPreviews.map(
                (preview) => preview.checksum,
              ),
            }
          : {}),
        ...(selectedPreviews.length
          ? {
              sourcePreview: {
                finalUrl: selectedPreviews[0].finalUrl,
                title: selectedPreviews[0].title,
                excerpt: selectedPreviews[0].excerpt,
                contentSha256: selectedPreviews[0].checksum,
              },
            }
          : {}),
      };
      await requireRunQueueSlot(tx);
      await tx`INSERT INTO agent_runs(id,quest_id,run_kind,content_item_id,agent_id,request_id,scenario,scope,status,adapter_id,model,harness_version) VALUES(${runId},NULL,'library_enrichment',${id},${agentId},${String(payload.requestId)},'draft',${JSON.stringify(scope)}::text::jsonb,'queued','opencode-go',${OPENCODE_GO_MODEL},${harness.version ?? null})`;
      await tx`INSERT INTO library_suggestions(id,content_item_id,run_id,item_version,project_candidates,model) VALUES(${crypto.randomUUID()},${id},${runId},${Number(item.version)},${JSON.stringify(scope.projectCandidates)}::text::jsonb,${OPENCODE_GO_MODEL})`;
      await tx`INSERT INTO run_events(id,run_id,sequence,type,payload) VALUES(${crypto.randomUUID()},${runId},1,'queued',${JSON.stringify({ kind: "library_enrichment", harnessId: "opencode-go" })}::text::jsonb)`;
      return { id: runId, created: true };
    });
    return Response.json(
      { run: result },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}
