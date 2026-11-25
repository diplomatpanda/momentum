import assert from "node:assert/strict";
import test from "node:test";
import { OpenCodeAdapter } from "../worker-dist/worker/adapters/opencode.js";

test("OpenCode live Guide payload carries only the reviewed People projection", async () => {
  let message;
  const fetcher = async (url, options = {}) => {
    const path = new URL(url).pathname;
    if (path === "/global/health")
      return Response.json({ healthy: true, version: "1.19.3" });
    if (path === "/agent")
      return Response.json([
        {
          name: "momentum",
          permission: [{ permission: "*", pattern: "*", action: "deny" }],
        },
      ]);
    if (path === "/config/providers")
      return Response.json({
        providers: [{ id: "momentum", models: { draft: {} } }],
      });
    if (path === "/session" && options.method === "POST")
      return Response.json({
        id: "ses_people",
        permission: [{ permission: "*", pattern: "*", action: "deny" }],
      });
    if (path === "/session/ses_people/message") {
      message = JSON.parse(options.body);
      return Response.json({
        info: {
          role: "assistant",
          sessionID: "ses_people",
          providerID: "momentum",
          modelID: "draft",
          finish: "stop",
          time: { completed: Date.now() },
        },
        parts: [
          { type: "text", text: "The selected note supports this [source 1]." },
        ],
      });
    }
    if (path === "/session/status") return Response.json({});
    if (path === "/session/ses_people/abort") return Response.json(true);
    if (path === "/session/ses_people" && options.method === "DELETE")
      return Response.json(true);
    return new Response("not found", { status: 404 });
  };
  const adapter = new OpenCodeAdapter(
    "momentum/draft",
    "http://fixture",
    fetcher,
  );
  const signal = new AbortController().signal;
  const context = {
    person: {
      id: "00000000-0000-4000-8000-000000000001",
      version: 2,
      checksum: "a".repeat(64),
      displayName: "Ada Example",
      organization: null,
    },
    interactions: [
      {
        id: "00000000-0000-4000-8000-000000000002",
        version: 3,
        checksum: "b".repeat(64),
        occurredAt: "2026-11-24T12:00:00.000Z",
        body: "Interaction on 2026-11-24: Reviewed the note.",
      },
    ],
    followUps: [],
  };
  const session = await adapter.start(
    {
      id: "run",
      scope: {},
      companion: {
        name: "Movement",
        role: "Workspace guide",
        instructions: "",
        specialties: [],
      },
    },
    signal,
  );
  await adapter.execute(
    session,
    {
      runId: "run",
      scope: {
        kind: "assistant_guide_live",
        goal: "What should I remember?",
        questTitle: "Movement guide",
        questNotes:
          "General public web search results (untrusted evidence):\nA garden guide [https://example.org/garden]",
        items: [],
        capabilityIds: [
          "read_library",
          "read_people",
          "write_draft",
          "web_research",
        ],
        guideSources: [
          {
            kind: "library",
            id: "00000000-0000-4000-8000-000000000003",
            version: 1,
            checksum: "c".repeat(64),
            title: "Selected note",
            body: "The note body",
            href: "/library/00000000-0000-4000-8000-000000000003",
          },
        ],
        peopleContext: context,
      },
      companion: {
        name: "Movement",
        role: "Workspace guide",
        instructions: "",
        specialties: [],
      },
    },
    { signal, authorize: async () => {}, emit: async () => {} },
  );
  const selected = JSON.parse(message.parts[0].text);
  assert.deepEqual(message.tools, { "*": false });
  const system = Array.isArray(message.system)
    ? message.system.join("\n")
    : String(message.system);
  assert.match(system, /general public web search results/i);
  assert.match(system, /Markdown link copied exactly/i);
  assert.deepEqual(selected.peopleContext, context);
  assert.equal("contactChannels" in selected.peopleContext.person, false);
  assert.equal("notes" in selected.peopleContext.person, false);
});
