import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import {
  guidePeopleContextMatches,
  guidePeopleSelectionMatchesContext,
} from "../lib/db/people-agent-context.ts";

const imports = createJiti(fileURLToPath(import.meta.url), {
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

const id = () => randomUUID();

test("live Guide accepts only explicit People summaries and rejects other modes", async () => {
  const { readLiveMovementInput } = await imports.import(
    "../lib/movement-live-input.ts",
  );
  const personId = id();
  const interactionId = id();
  const input = readLiveMovementInput("guide", {
    destination: "opencode",
    requestId: id(),
    question: "What should I remember?",
    sources: [],
    people: { personId, interactionIds: [interactionId], followUpInteractionIds: [] },
    target: null,
    previousRunId: null,
    revisionNote: null,
  });
  assert.deepEqual(input.people, {
    personId,
    interactionIds: [interactionId],
    followUpInteractionIds: [],
  });
  assert.throws(
    () =>
      readLiveMovementInput("briefing", {
        destination: "opencode",
        requestId: id(),
        question: "",
        sources: [{ kind: "library", id: id() }],
        people: { personId, interactionIds: [], followUpInteractionIds: [] },
        target: null,
        previousRunId: null,
        revisionNote: null,
      }),
    /People context is available only to Movement Guide/,
  );
});

function context(personId, interactionId) {
  return {
    person: {
      id: personId,
      version: 2,
      checksum: "a".repeat(64),
      displayName: "Ada Example",
      organization: null,
    },
    interactions: [
      {
        id: interactionId,
        version: 3,
        checksum: "b".repeat(64),
        occurredAt: "2026-11-24T12:00:00.000Z",
        body: "Interaction on 2026-11-24: Reviewed the draft.",
      },
    ],
    followUps: [],
  };
}

test("People context survives JSONB key reordering and detects stale evidence", () => {
  const personId = id();
  const interactionId = id();
  const original = context(personId, interactionId);
  const roundTripped = {
    person: {
      displayName: original.person.displayName,
      organization: original.person.organization,
      checksum: original.person.checksum,
      version: original.person.version,
      id: original.person.id,
    },
    interactions: [
      {
        body: original.interactions[0].body,
        occurredAt: original.interactions[0].occurredAt,
        checksum: original.interactions[0].checksum,
        version: original.interactions[0].version,
        id: original.interactions[0].id,
      },
    ],
    followUps: [],
  };
  assert.equal(guidePeopleContextMatches(original, roundTripped), true);
  assert.equal(
    guidePeopleSelectionMatchesContext(
      { personId, interactionIds: [interactionId], followUpInteractionIds: [] },
      original,
    ),
    true,
  );
  assert.equal(
    guidePeopleSelectionMatchesContext(
      { personId, interactionIds: [], followUpInteractionIds: [] },
      original,
    ),
    false,
  );
});
