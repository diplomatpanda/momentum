import assert from "node:assert/strict";
import test from "node:test";
import { crewSearchHooks } from "../ops/opencode/crew-search.mjs";

test("Crew search consumes a private envelope and reads only its own session", async () => {
  const validator = { min: () => validator, max: () => validator };
  const plugin = crewSearchHooks({ string: () => validator });
  const key = "search_selected_library";
  const sources = [
    { title: "Other source", body: "Unrelated record" },
    { title: "Selected source", body: "Blue cartridge" },
  ];
  const parts = [
    { type: "text", text: JSON.stringify({ momentumCrewSearch: sources }) },
    { type: "text", text: "Draft the answer" },
  ];
  try {
    await plugin["chat.message"](
      { sessionID: "first" },
      {
        message: { agent: "momentum", tools: { "*": false, [key]: true } },
        parts,
      },
    );
    assert.equal(parts.length, 1);
    assert.equal(parts[0].text, "Draft the answer");
    const search = plugin.tool[key].execute;
    const context = { sessionID: "first", agent: "momentum" };
    const found = await search({ query: "cartridge" }, context);
    assert.deepEqual(JSON.parse(found.output), {
      results: [
        { reference: 2, title: "Selected source", excerpt: "Blue cartridge" },
      ],
    });
    await assert.rejects(
      search({ query: "cartridge" }, { ...context, sessionID: "other" }),
      /unavailable/,
    );
    await assert.rejects(
      search({ query: "cartridge", path: "/etc" }, context),
      /unavailable/,
    );
    await plugin.event({
      event: { type: "session.idle", properties: { sessionID: "first" } },
    });
    await assert.rejects(
      search({ query: "cartridge" }, context),
      /unavailable/,
    );
  } finally {
    plugin.dispose();
  }
});
