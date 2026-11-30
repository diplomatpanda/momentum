import assert from "node:assert/strict";
import test from "node:test";

import {
  FollowUpTransitionError,
  followUpResultChecksum,
  listFollowUps,
  replayFollowUpAction,
  transitionFollowUp,
} from "../lib/m25-follow-up-transition.mjs";

const current = {
  id: "interaction-a",
  personId: "person-a",
  version: 4,
  summary: "Keep the original summary",
  followUpStatus: "pending",
  followUpOn: "2026-11-23",
  followUpSnoozedUntil: null,
  followUpCompletedAt: null,
};

const request = {
  ownerKey: "local",
  personId: "person-a",
  interactionId: "interaction-a",
  requestId: "request-a",
  action: "reschedule",
  expectedVersion: 4,
  expectedFollowUpOn: "2026-11-23",
  expectedSnoozedUntil: null,
  requestedFollowUpOn: "2026-11-30",
  requestedSnoozedUntil: null,
};

function code(error) {
  assert.ok(error instanceof FollowUpTransitionError);
  return error.code;
}

test("receipt checksums use PostgreSQL's millisecond timestamp representation", () => {
  assert.equal(
    followUpResultChecksum({
      ...current,
      occurredAt: "2026-11-23T14:00:00.123456Z",
    }),
    followUpResultChecksum({
      ...current,
      occurredAt: "2026-11-23T14:00:00.123Z",
    }),
  );
});

test("transition preserves mutable snapshot fields and validates timestamps", () => {
  const result = transitionFollowUp({
    current,
    currentDate: "2026-11-23",
    ...request,
  });
  assert.equal(result.next.summary, current.summary);
  assert.throws(
    () =>
      transitionFollowUp({
        current,
        currentDate: "2026-11-23",
        completedAt: "not-a-timestamp",
        ...request,
        action: "complete",
        requestedFollowUpOn: null,
      }),
    (error) => code(error) === "invalid-input",
  );
});

test("replay rejects a valid checksum for the wrong target", () => {
  const result = transitionFollowUp({
    current,
    currentDate: "2026-11-23",
    ...request,
  });
  assert.throws(
    () =>
      replayFollowUpAction({
        record: {
          requestId: request.requestId,
          personId: request.personId,
          interactionId: request.interactionId,
          payloadHash: result.payloadHash,
          resultingVersion: result.next.version,
          resultChecksum: result.resultChecksum,
        },
        request,
        resultSnapshot: { ...result.next, id: "other-interaction" },
      }),
    (error) => code(error) === "integrity-failure",
  );
});

test("follow-up list exposes only action-safe fields", () => {
  const result = listFollowUps(
    [
      {
        ...current,
        contactChannels: ["private@example.invalid"],
        provenance: [{ source: "private" }],
      },
    ],
    { currentDate: "2026-11-23" },
  );
  assert.deepEqual(Object.keys(result[0]).sort(), [
    "bucket",
    "followUpCompletedAt",
    "followUpOn",
    "followUpSnoozedUntil",
    "followUpStatus",
    "id",
    "personId",
    "version",
  ]);
  assert.equal("contactChannels" in result[0], false);
  assert.equal("provenance" in result[0], false);
  assert.throws(
    () =>
      listFollowUps([{ ...current, ownerKey: "foreign" }], {
        currentDate: "2026-11-23",
      }),
    (error) => code(error) === "owner-conflict",
  );
});

test("status transitions preserve strict date boundaries", () => {
  const snoozed = transitionFollowUp({
    current,
    currentDate: "2026-11-23",
    ...request,
    action: "snooze",
    requestedFollowUpOn: null,
    requestedSnoozedUntil: "2026-11-30",
  });
  assert.equal(snoozed.next.followUpStatus, "snoozed");
  assert.throws(
    () =>
      transitionFollowUp({
        current,
        currentDate: "2026-11-23",
        ...request,
        action: "snooze",
        requestedFollowUpOn: null,
        requestedSnoozedUntil: "2026-11-23",
      }),
    (error) => code(error) === "invalid-date",
  );
});

test("completed follow-ups hash and preserve an optional resulting interaction", () => {
  const completed = transitionFollowUp({
    current: {
      ...current,
      occurredAt: "2026-11-23T12:00:00.000Z",
      ownerKey: "local",
    },
    currentDate: "2026-11-23",
    completedAt: "2026-11-23T13:00:00.000Z",
    ownerKey: "local",
    personId: "person-a",
    interactionId: "interaction-a",
    requestId: "request-result",
    action: "complete",
    expectedVersion: 4,
    expectedFollowUpOn: "2026-11-23",
    expectedSnoozedUntil: null,
    requestedFollowUpOn: null,
    requestedSnoozedUntil: null,
    resultingInteraction: {
      occurredAt: "2026-11-23T14:00:00.000Z",
      summary: "Sent the requested update",
      channel: "email",
    },
  });
  assert.equal(completed.request.resultingInteraction.channel, "email");
  assert.notEqual(
    completed.payloadHash,
    transitionFollowUp({
      current: {
        ...current,
        occurredAt: "2026-11-23T12:00:00.000Z",
        ownerKey: "local",
      },
      currentDate: "2026-11-23",
      completedAt: "2026-11-23T13:00:00.000Z",
      ownerKey: "local",
      personId: "person-a",
      interactionId: "interaction-a",
      requestId: "request-result",
      action: "complete",
      expectedVersion: 4,
      expectedFollowUpOn: "2026-11-23",
      expectedSnoozedUntil: null,
      requestedFollowUpOn: null,
      requestedSnoozedUntil: null,
      resultingInteraction: null,
    }).payloadHash,
  );
  assert.throws(
    () =>
      transitionFollowUp({
        current,
        currentDate: "2026-11-23",
        ...request,
        resultingInteraction: {
          occurredAt: "2026-11-23T14:00:00.000Z",
          summary: "Not allowed while snoozing",
          channel: "note",
        },
      }),
    (error) => code(error) === "invalid-action",
  );
});
