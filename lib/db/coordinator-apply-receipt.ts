import { randomUUID } from "node:crypto";
import type { getDb } from "./client";
import {
  validateCoordinatorProposal,
  type CoordinatorProposal,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-codec.ts";
import {
  readCoordinatorOwnerReviewInTransaction,
  type CoordinatorOwnerReview,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-read.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class CoordinatorApplyReceiptError extends Error {
  readonly reason: "not_found" | "conflict" | "integrity" | "invalid";

  constructor(
    message: string,
    reason: CoordinatorApplyReceiptError["reason"] = "conflict",
  ) {
    super(message);
    this.name = "CoordinatorApplyReceiptError";
    this.reason = reason;
  }
}

export type CoordinatorApplyReceiptInput = {
  requestId: string;
  runId: string;
  selectedItemIds: string[];
};

export type CoordinatorApplyReceipt = {
  id: string;
  ownerKey: "local";
  requestId: string;
  runId: string;
  runKind: "assistant_coordinator";
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  selectedItemIds: string[];
  result: "recorded";
};

export type CoordinatorApplyReceiptResult = {
  created: boolean;
  receipt: CoordinatorApplyReceipt;
};

function fail(
  reason: CoordinatorApplyReceiptError["reason"],
  message: string,
): never {
  throw new CoordinatorApplyReceiptError(message, reason);
}

function uuid(value: string, field: string): string {
  if (!UUID_V4.test(value)) fail("invalid", `${field} must be a UUID-v4.`);
  return value.toLowerCase();
}

function selectedIds(values: string[]): string[] {
  if (!Array.isArray(values) || values.length < 1 || values.length > 25)
    fail("invalid", "selectedItemIds must contain 1 through 25 items.");
  const normalized = values.map((value, index) =>
    uuid(value, `selectedItemIds[${index}]`),
  );
  if (new Set(normalized).size !== normalized.length)
    fail("invalid", "selectedItemIds must not contain duplicates.");
  return normalized.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function stringValue(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0)
    fail("integrity", `Receipt row is missing ${key}.`);
  return value;
}

function numberValue(row: Row, key: string): number {
  const value = Number(row[key]);
  if (!Number.isSafeInteger(value) || value < 1)
    fail("integrity", `Receipt row has an invalid ${key}.`);
  return value;
}

function parseIds(value: unknown): string[] {
  if (!Array.isArray(value))
    fail("integrity", "Receipt item IDs are malformed.");
  return selectedIds(value.map((entry) => String(entry)));
}

function receiptFromRow(row: Row): CoordinatorApplyReceipt {
  return {
    id: stringValue(row, "id"),
    ownerKey: "local",
    requestId: stringValue(row, "request_id"),
    runId: stringValue(row, "run_id"),
    runKind: "assistant_coordinator",
    proposalVersion: numberValue(row, "proposal_version"),
    immutableArtifactChecksum: stringValue(row, "immutable_artifact_checksum"),
    selectionFingerprint: stringValue(row, "selection_fingerprint"),
    selectedItemIds: parseIds(row.selected_item_ids),
    result: "recorded",
  };
}

function proposalFromReview(
  review: CoordinatorOwnerReview,
): CoordinatorProposal {
  try {
    return validateCoordinatorProposal(JSON.parse(review.artifact.body));
  } catch {
    fail("integrity", "The reviewed coordinator proposal is malformed.");
  }
}

function proposalItemIds(review: CoordinatorOwnerReview): Set<string> {
  const proposal = proposalFromReview(review);
  return new Set(
    [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ].map((edit) => edit.itemId),
  );
}

function receiptMatches(
  receipt: CoordinatorApplyReceipt,
  input: CoordinatorApplyReceiptInput,
  selected: string[],
  review: CoordinatorOwnerReview,
): boolean {
  return (
    receipt.requestId === input.requestId &&
    receipt.runId === input.runId &&
    receipt.proposalVersion === review.selection.proposalVersion &&
    receipt.immutableArtifactChecksum ===
      review.selection.immutableArtifactChecksum &&
    receipt.selectionFingerprint === review.selection.selectionFingerprint &&
    JSON.stringify(receipt.selectedItemIds) === JSON.stringify(selected)
  );
}

function receiptIdentity(review: CoordinatorOwnerReview, selected: string[]) {
  return {
    proposalVersion: review.selection.proposalVersion,
    immutableArtifactChecksum: review.selection.immutableArtifactChecksum,
    selectionFingerprint: review.selection.selectionFingerprint,
    selectedItemIds: selected,
  };
}

export async function recordCoordinatorApplyReceiptInTransaction(
  tx: Tx,
  input: CoordinatorApplyReceiptInput,
): Promise<CoordinatorApplyReceiptResult> {
  const requestId = uuid(input.requestId, "requestId");
  const runId = uuid(input.runId, "runId");
  const selected = selectedIds(input.selectedItemIds);
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${requestId}, 134))`;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${runId}, 135))`;

  const review = await readCoordinatorOwnerReviewInTransaction(tx, runId);
  if (!review)
    fail("not_found", "Coordinator review is not available to this owner.");
  if (review.run.status !== "completed" || review.run.reviewState !== "pending")
    fail("conflict", "Coordinator review is no longer awaiting owner apply.");

  const allowed = proposalItemIds(review);
  if (selected.some((itemId) => !allowed.has(itemId)))
    fail("invalid", "Selected item is not part of the immutable proposal.");

  const identity = receiptIdentity(review, selected);
  const [requestRow] = await tx`
    SELECT id,request_id,run_id,proposal_version,immutable_artifact_checksum,
      selection_fingerprint,selected_item_ids,result
    FROM coordinator_apply_receipts
    WHERE owner_key='local' AND request_id=${requestId}
    FOR UPDATE
  `;
  if (requestRow) {
    const receipt = receiptFromRow(requestRow as Row);
    if (
      !receiptMatches(
        receipt,
        { requestId, runId, selectedItemIds: selected },
        selected,
        review,
      )
    )
      fail(
        "conflict",
        "Apply request ID belongs to a different reviewed selection.",
      );
    return { created: false, receipt };
  }

  const [runRow] = await tx`
    SELECT id,request_id,run_id,proposal_version,immutable_artifact_checksum,
      selection_fingerprint,selected_item_ids,result
    FROM coordinator_apply_receipts
    WHERE owner_key='local' AND run_id=${runId}
    FOR UPDATE
  `;
  if (runRow)
    fail("conflict", "Coordinator run already has an owner apply receipt.");

  const id = randomUUID();
  const [created] = await tx`
    INSERT INTO coordinator_apply_receipts
      (id,owner_key,request_id,run_id,run_kind,proposal_version,
       immutable_artifact_checksum,selection_fingerprint,selected_item_ids,result)
    VALUES
      (${id},'local',${requestId},${runId},'assistant_coordinator',
       ${identity.proposalVersion},${identity.immutableArtifactChecksum},
       ${identity.selectionFingerprint},${JSON.stringify(identity.selectedItemIds)}::text::jsonb,
       'recorded')
    RETURNING id,request_id,run_id,proposal_version,immutable_artifact_checksum,
      selection_fingerprint,selected_item_ids,result
  `;
  return { created: true, receipt: receiptFromRow(created as Row) };
}

export async function recordCoordinatorApplyReceipt(
  input: CoordinatorApplyReceiptInput,
): Promise<CoordinatorApplyReceiptResult> {
  const { getDb } = await import("./client");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", (tx) =>
    recordCoordinatorApplyReceiptInTransaction(tx, input),
  );
}
