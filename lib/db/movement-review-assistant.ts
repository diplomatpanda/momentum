import { createHash } from "node:crypto";
import { getDb } from "./client";
import {
  getLiveMovementDetail,
  getLiveMovementPreflight,
  submitLiveMovement,
} from "./movement-live";
import {
  readLiveMovementInput,
  type LiveMovementInput,
} from "../movement-live-input";
import { WorkspaceError } from "../workspace";
import { checkPublicWebResearchService } from "../web-research";

const digest = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const asDate = (value: unknown) =>
  value instanceof Date ? value.toISOString() : String(value);
const missing = (message: string): never => {
  throw new WorkspaceError(message, 404);
};
const conflict = (message: string): never => {
  throw new WorkspaceError(message, 409);
};

export type ReviewItemForAssistant = {
  id: string;
  contentItemId: string;
  title: string;
  rawText: string;
  sourceId: string;
  sourceName: string;
  sourcePath: string;
  sourceVersion: number;
  sourceChecksum: string;
  itemVersion: number;
  itemState: string;
  originalUrl: string | null;
};

async function readItem(itemId: string) {
  const { sql } = getDb();
  const [row] = await sql`
    SELECT i.id,i.content_item_id,c.body AS reviewed_body,i.source_id,i.source_checksum,
      i.source_version,i.version AS item_version,i.state,
      c.title,c.original_url,s.source_name,s.source_path
    FROM movement_review_items i
    JOIN content_items c ON c.owner_key=i.owner_key AND c.id=i.content_item_id
    JOIN movement_review_sources s ON s.owner_key=i.owner_key
      AND s.source_id=i.source_id AND s.source_checksum=i.source_checksum
      AND s.source_version=i.source_version
    WHERE i.owner_key='local' AND i.id=${itemId} AND i.state <> 'deleted'
      AND c.kind='Review' AND c.status='active'
  `;
  if (!row) return null;
  return {
    id: String(row.id),
    contentItemId: String(row.content_item_id),
    title: String(row.title || row.source_name || "Review item"),
    rawText: String(row.reviewed_body),
    sourceId: String(row.source_id),
    sourceName: String(row.source_name),
    sourcePath: String(row.source_path),
    sourceVersion: Number(row.source_version),
    sourceChecksum: String(row.source_checksum),
    itemVersion: Number(row.item_version),
    itemState: String(row.state),
    originalUrl: row.original_url == null ? null : String(row.original_url),
  } satisfies ReviewItemForAssistant;
}

function itemSummary(item: ReviewItemForAssistant) {
  return {
    id: item.id,
    contentItemId: item.contentItemId,
    source: {
      id: item.sourceId,
      version: item.sourceVersion,
      checksum: item.sourceChecksum,
    },
    version: item.itemVersion,
    state: item.itemState,
  };
}

function makeInput(
  itemId: string,
  value: Record<string, unknown>,
): LiveMovementInput {
  return readLiveMovementInput(
    "guide",
    {
      ...value,
      reviewItemId: itemId,
      target: null,
      sources: [],
      // Review turns never inherit People context from a manipulated client
      // payload; only the exact item excerpt is authorized.
      people: null,
    },
    { allowReviewItem: true },
  );
}

async function assertPreviousTurn(
  itemId: string,
  previousRunId: string | null,
) {
  if (!previousRunId) return;
  const { sql } = getDb();
  const [binding] = await sql`
    SELECT 1 FROM movement_review_assistant_turns
    WHERE owner_key='local' AND review_item_id=${itemId} AND run_id=${previousRunId}
  `;
  if (!binding)
    conflict("The earlier assistant turn is not for this Review item.");
}

export async function getMovementReviewAssistantPreflight(
  itemId: string,
  value: Record<string, unknown>,
) {
  const item = await readItem(itemId);
  if (!item) return missing("Review item not found.");
  if (Buffer.byteLength(item.rawText, "utf8") > 32_768)
    conflict("This Review item is too large to read safely.");
  const input = makeInput(itemId, value);
  await assertPreviousTurn(itemId, input.previousRunId);
  const preflight = await getLiveMovementPreflight("guide", input);
  const researchAvailable = preflight.webResearch.enabled
    ? await checkPublicWebResearchService()
    : true;
  const destination =
    !researchAvailable && preflight.destination.available
      ? {
          ...preflight.destination,
          available: false,
          reason: "The public web research service is not responding.",
        }
      : preflight.destination;
  const clientPreflight = Object.fromEntries(
    Object.entries(preflight).filter(([key]) => key !== "review"),
  ) as Omit<typeof preflight, "review">;
  return {
    reviewItem: itemSummary(item),
    disclosure: {
      destination,
      data: {
        reviewItemId: item.id,
        reviewItemVersion: item.itemVersion,
        excerptBytes: Buffer.byteLength(item.rawText, "utf8"),
        rawReaderFrameExcluded: true,
        followUp: preflight.reviewFollowUp
          ? {
              previousQuestion: preflight.reviewFollowUp.question,
              previousAnswer: preflight.reviewFollowUp.answer,
            }
          : null,
        readerPreview: preflight.readerPreview ?? null,
      },
    },
    // The browser needs the fingerprint and destination only. Do not return
    // private source names, paths, or raw review text to the client.
    preflight: {
      ...clientPreflight,
      destination,
      sources: clientPreflight.sources.map(
        ({ kind, id, version, checksum }) => ({
          kind,
          id,
          version,
          checksum,
        }),
      ),
      peopleContext: null,
    },
  };
}

export async function submitMovementReviewAssistant(
  itemId: string,
  value: Record<string, unknown>,
) {
  const item = await readItem(itemId);
  if (!item) return missing("Review item not found.");
  const input = makeInput(itemId, value);
  await assertPreviousTurn(itemId, input.previousRunId);
  const result = await submitLiveMovement("guide", input);
  return { ...result, reviewItem: itemSummary(item) };
}

export async function getMovementReviewAssistant(itemId: string) {
  const item = await readItem(itemId);
  if (!item) return null;
  const { sql } = getDb();
  const rows = await sql`
    SELECT t.run_id,t.request_id,t.item_version,t.item_checksum,t.created_at,
      r.status,r.review_state,r.version,r.error_message
    FROM movement_review_assistant_turns t
    JOIN agent_runs r ON r.id=t.run_id
    WHERE t.owner_key='local' AND t.review_item_id=${itemId}
    ORDER BY t.created_at DESC,t.id DESC LIMIT 20
  `;
  const turns = [];
  for (const row of rows) {
    const detail = await getLiveMovementDetail(String(row.run_id), {
      allowReview: true,
    });
    if (!detail) continue;
    const safeRequest = {
      ...detail.request,
      sources: detail.request.sources.map(
        ({ kind, id, version, checksum }) => ({
          kind,
          id,
          version,
          checksum,
        }),
      ),
    };
    turns.push({
      run: detail.run,
      request: safeRequest,
      mode: detail.mode,
      stale:
        detail.stale ||
        Number(row.item_version) !== item.itemVersion ||
        String(row.item_checksum) !== digest(item.rawText),
      events: detail.events,
      artifact: detail.artifact,
      createdAt: asDate(row.created_at),
    });
  }
  return {
    reviewItem: itemSummary(item),
    turns,
    history: turns.map((turn) => ({
      id: turn.run.id,
      question: turn.request.question,
      answer: turn.artifact?.body ?? null,
      status:
        turn.run.status === "completed"
          ? ("ready" as const)
          : turn.run.status === "failed" || turn.run.status === "cancelled"
            ? ("failed" as const)
            : ("queued" as const),
      createdAt: turn.createdAt,
    })),
  };
}

export async function getMovementReviewAssistantTurn(
  itemId: string,
  runId: string,
) {
  const item = await readItem(itemId);
  if (!item) return null;
  const { sql } = getDb();
  const [binding] = await sql`
    SELECT item_version,item_checksum FROM movement_review_assistant_turns
    WHERE owner_key='local' AND review_item_id=${itemId} AND run_id=${runId}
  `;
  if (!binding) return null;
  const detail = await getLiveMovementDetail(runId, { allowReview: true });
  if (!detail) return null;
  const safeRequest = {
    ...detail.request,
    sources: detail.request.sources.map(({ kind, id, version, checksum }) => ({
      kind,
      id,
      version,
      checksum,
    })),
  };
  return {
    reviewItem: itemSummary(item),
    ...detail,
    request: safeRequest,
    stale:
      detail.stale ||
      Number(binding.item_version) !== item.itemVersion ||
      String(binding.item_checksum) !== digest(item.rawText),
  };
}
