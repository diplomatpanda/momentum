export const M25_FOLLOW_UP_ACTIONS: readonly [
  "snooze",
  "complete",
  "reschedule",
];
export const M25_FOLLOW_UP_STATUSES: readonly [
  "none",
  "pending",
  "snoozed",
  "completed",
];
export const M25_FOLLOW_UP_LIST_LIMIT: number;
export const M25_FOLLOW_UP_LIST_MAX: number;

export type FollowUpAction = "snooze" | "complete" | "reschedule";
export type FollowUpStatus = "none" | "pending" | "snoozed" | "completed";

export type FollowUpInteraction = {
  id: string;
  ownerKey?: string;
  personId: string;
  version: number;
  occurredAt?: string;
  summary?: string;
  channel?: string;
  followUpOn: string | null;
  followUpStatus: FollowUpStatus;
  followUpSnoozedUntil: string | null;
  followUpCompletedAt: string | null;
  sourceItemId?: string | null;
  sourceItemVersion?: number | null;
  createdAt?: string;
  updatedAt?: string;
};

export type FollowUpActionRequest = {
  ownerKey: string;
  personId: string;
  interactionId: string;
  requestId: string;
  action: FollowUpAction;
  expectedVersion: number;
  expectedFollowUpOn: string | null;
  expectedSnoozedUntil: string | null;
  requestedFollowUpOn: string | null;
  requestedSnoozedUntil: string | null;
  resultingInteraction?: {
    occurredAt: string;
    summary: string;
    channel: string;
  };
};

export class FollowUpTransitionError extends Error {
  code: string;
}

export function normalizeFollowUpActionRequest(
  input: unknown,
): FollowUpActionRequest;
export function followUpActionPayloadHash(input: unknown): string;
export function followUpResultChecksum(input: FollowUpInteraction): string;
export function transitionFollowUp(input: Record<string, unknown>): {
  request: FollowUpActionRequest;
  current: FollowUpInteraction;
  next: FollowUpInteraction;
  payloadHash: string;
  resultChecksum: string;
};
export function replayFollowUpAction(input: {
  record: Record<string, unknown>;
  request: FollowUpActionRequest | Record<string, unknown>;
  resultSnapshot: FollowUpInteraction;
}): {
  replayed: true;
  result: FollowUpInteraction;
  record: Record<string, unknown>;
};
export function listFollowUps(
  rows: Array<Record<string, unknown>>,
  options?: {
    view?: "all" | "overdue" | "today" | "upcoming";
    currentDate: string;
    limit?: number;
  },
): Array<FollowUpInteraction & { bucket: "overdue" | "today" | "upcoming" }>;
