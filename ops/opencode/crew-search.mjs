// The runner receives these snapshots once per confirmed Momentum session.
// The tool only searches in memory and cannot open files or use the network.
export function crewSearchHooks(schema) {
  const name = "search_selected_library";
  const scopes = new Map();
  const clear = (id) => {
    clearTimeout(scopes.get(id)?.timer);
    scopes.delete(id);
  };
  return {
    "chat.message": async ({ sessionID }, { message, parts }) => {
      clear(sessionID);
      if (
        !["momentum", "generalist"].includes(message.agent) ||
        message.tools?.[name] !== true
      )
        return;
      if (
        message.tools["*"] !== false ||
        Object.keys(message.tools).length !== 2
      )
        throw new Error("Unexpected Crew tool policy.");
      const [envelope] = parts;
      if (
        envelope?.type !== "text" ||
        Buffer.byteLength(envelope.text) > 36_000
      )
        throw new Error("Missing Crew search scope.");
      const { momentumCrewSearch: sources } = JSON.parse(envelope.text);
      if (
        !Array.isArray(sources) ||
        !sources.length ||
        sources.length > 5 ||
        sources.some(
          (source) =>
            typeof source?.title !== "string" ||
            typeof source.body !== "string",
        )
      )
        throw new Error("Invalid Crew search scope.");
      if (scopes.size >= 8) throw new Error("Crew search is busy.");
      // Keep the envelope out of the model prompt and the session transcript.
      parts.shift();
      scopes.set(sessionID, {
        sources,
        calls: 0,
        timer: setTimeout(() => clear(sessionID), 120_000).unref(),
      });
    },
    event: async ({ event }) => {
      if (event.type === "session.idle") clear(event.properties?.sessionID);
      if (event.type === "session.deleted") clear(event.properties?.info?.id);
    },
    dispose() {
      for (const id of scopes.keys()) clear(id);
    },
    tool: {
      [name]: {
        description:
          "Search only the approved Library snapshots supplied to this run.",
        args: { query: schema.string().min(1).max(200) },
        async execute(args, { sessionID, agent, abort }) {
          abort?.throwIfAborted();
          const scope = scopes.get(sessionID);
          const query =
            typeof args?.query === "string"
              ? args.query.trim().toLowerCase()
              : "";
          if (
            !scope ||
            !["momentum", "generalist"].includes(agent) ||
            !query ||
            query.length > 200 ||
            Object.keys(args).length !== 1 ||
            scope.calls >= 3
          )
            throw new Error("Crew search is unavailable for this call.");
          scope.calls++;
          const results = scope.sources.flatMap(({ title, body }, index) => {
            const offset = body.toLowerCase().indexOf(query);
            if (offset < 0 && !title.toLowerCase().includes(query)) return [];
            const from = Math.max(0, offset - 300);
            return [
              {
                reference: index + 1,
                title,
                excerpt: body.slice(from, from + 700),
              },
            ];
          });
          return {
            title: "Search selected Library sources",
            output: JSON.stringify({ results }),
          };
        },
      },
    },
  };
}
