import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import {
  guidePeopleContextMatches,
  guidePeopleSelectionMatchesContext,
  readGuidePeopleContext,
} from "../lib/db/people-agent-context.ts";
import { parseScope } from "../worker-dist/worker/scope.js";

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
    people: {
      personId,
      interactionIds: [interactionId],
      followUpInteractionIds: [],
    },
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

test("Guide People projection is stable when web and worker timestamp parsers differ", async () => {
  const personId = id();
  const interactionId = id();
  const person = {
    id: personId,
    version: 2,
    display_name: "Ada Example",
    organization: "Example Org",
  };
  const selection = {
    personId,
    interactionIds: [interactionId],
    followUpInteractionIds: [],
  };
  const txFor = (occurred_at, follow_up_on = null) => {
    const tx = async (strings) => {
      const query = strings.join(" ");
      if (query.includes("FROM people")) return [person];
      if (query.includes("FROM person_interactions"))
        return [
          {
            id: interactionId,
            person_id: personId,
            version: 3,
            occurred_at,
            summary: "Reviewed the draft",
            follow_up_on,
            follow_up_status: follow_up_on === null ? null : "pending",
          },
        ];
      return [];
    };
    tx.array = (values) => values;
    return tx;
  };
  const web = await readGuidePeopleContext(
    txFor(new Date("2026-11-24T12:00:00.000Z")),
    selection,
  );
  const worker = await readGuidePeopleContext(
    txFor("2026-11-24 12:00:00+00"),
    selection,
  );
  assert.deepEqual(web, worker);
  assert.equal(
    web.context?.interactions[0].occurredAt,
    "2026-11-24T12:00:00.000Z",
  );

  const followUpSelection = {
    personId,
    interactionIds: [],
    followUpInteractionIds: [interactionId],
  };
  const followUpWeb = await readGuidePeopleContext(
    txFor(
      new Date("2026-11-24T12:00:00.000Z"),
      new Date("2026-11-28T00:00:00.000Z"),
    ),
    followUpSelection,
  );
  const followUpWorker = await readGuidePeopleContext(
    txFor("2026-11-24 12:00:00+00", "2026-11-28"),
    followUpSelection,
  );
  assert.deepEqual(followUpWeb, followUpWorker);
  assert.match(
    followUpWorker.context?.followUps[0].body ?? "",
    /Follow-up: 2026-11-28 \(pending\)/,
  );
});

test("worker uses the shared Movement byte limit instead of an 8 KiB summary cap", () => {
  const personId = id();
  const interactionId = id();
  const base = {
    kind: "assistant_guide_live",
    goal: "Remember this",
    questTitle: "Movement guide",
    questNotes: null,
    items: [],
    capabilityIds: ["read_library", "read_people", "write_draft"],
    guideSources: [],
    movement: { agentVersion: 1, destination: "opencode", target: null },
  };
  const within = {
    ...base,
    peopleContext: {
      person: {
        id: personId,
        version: 1,
        checksum: "a".repeat(64),
        displayName: "Ada",
        organization: null,
      },
      interactions: [
        {
          id: interactionId,
          version: 1,
          checksum: "b".repeat(64),
          occurredAt: "2026-11-24T12:00:00.000Z",
          body: "x".repeat(9000),
        },
      ],
      followUps: [],
    },
  };
  assert.ok(parseScope(within));
  assert.equal(
    parseScope({
      ...within,
      peopleContext: {
        ...within.peopleContext,
        interactions: [
          { ...within.peopleContext.interactions[0], body: "x".repeat(33_000) },
        ],
      },
    }),
    null,
  );
});
