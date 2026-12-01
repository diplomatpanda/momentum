import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const BASE = "https://opencode.ai/inference/go";
const MODEL = "deepseek-v4.1-flash";
const REQUEST_LIMIT = 128 * 1024;
const RESPONSE_LIMIT = 512 * 1024;
const TOOL_ARGUMENT_LIMIT = 4 * 1024;
const TOOL_RESULT_LIMIT = 16 * 1024;
const TOOL_NAME = "search_selected_library";
const TOOL_SCHEMA = Object.freeze({
  type: "function",
  function: Object.freeze({
    name: TOOL_NAME,
    description:
      "Search only the approved Library snapshots supplied to this run.",
    parameters: Object.freeze({
      type: "object",
      additionalProperties: false,
      properties: Object.freeze({
        query: Object.freeze({ type: "string", minLength: 1, maxLength: 200 }),
      }),
      required: Object.freeze(["query"]),
    }),
  }),
});

function textMessage(message) {
  return (
    ["system", "user", "assistant"].includes(message?.role) &&
    (typeof message.content === "string" ||
      (Array.isArray(message.content) &&
        message.content.every(
          (part) => part?.type === "text" && typeof part.text === "string",
        )))
  );
}

function validToolSchema(tools) {
  if (!Array.isArray(tools) || tools.length !== 1) return false;
  const [tool] = tools;
  const params = tool?.function?.parameters;
  const query = params?.properties?.query;
  return (
    tool?.type === "function" &&
    tool.function.name === TOOL_NAME &&
    params?.type === "object" &&
    (params.additionalProperties === undefined ||
      params.additionalProperties === false) &&
    params.required?.length === 1 &&
    params.required[0] === "query" &&
    Object.keys(params.properties ?? {}).length === 1 &&
    query?.type === "string" &&
    query.minLength === 1 &&
    query.maxLength === 200
  );
}

function normalizeMessages(messages, allowTools) {
  const pending = new Set();
  const seen = new Set();
  const normalized = [];
  for (const message of messages) {
    if (
      allowTools &&
      message?.role === "assistant" &&
      Array.isArray(message.tool_calls)
    ) {
      if (
        !message.tool_calls.length ||
        message.tool_calls.length > 3 ||
        pending.size ||
        !(message.content == null || textMessage(message))
      )
        return null;
      const calls = [];
      for (const call of message.tool_calls) {
        if (
          call?.type !== "function" ||
          typeof call.id !== "string" ||
          !/^[A-Za-z0-9_-]{1,104}$/.test(call.id) ||
          seen.has(call.id) ||
          seen.size >= 3 ||
          call.function?.name !== TOOL_NAME ||
          typeof call.function.arguments !== "string" ||
          Buffer.byteLength(call.function.arguments, "utf8") >
            TOOL_ARGUMENT_LIMIT
        )
          return null;
        try {
          const args = JSON.parse(call.function.arguments);
          if (
            !args ||
            typeof args !== "object" ||
            Array.isArray(args) ||
            Object.keys(args).length !== 1 ||
            typeof args.query !== "string" ||
            !args.query.trim() ||
            args.query.length > 200
          )
            return null;
        } catch {
          return null;
        }
        pending.add(call.id);
        seen.add(call.id);
        calls.push({
          id: call.id,
          type: "function",
          function: { name: TOOL_NAME, arguments: call.function.arguments },
        });
      }
      normalized.push({
        role: "assistant",
        content: safeContent(message.content),
        tool_calls: calls,
      });
      continue;
    }
    if (
      allowTools &&
      message?.role === "tool" &&
      typeof message.tool_call_id === "string" &&
      pending.has(message.tool_call_id) &&
      typeof message.content === "string" &&
      Buffer.byteLength(message.content, "utf8") <= TOOL_RESULT_LIMIT
    ) {
      pending.delete(message.tool_call_id);
      normalized.push({
        role: "tool",
        tool_call_id: message.tool_call_id,
        content: message.content,
      });
      continue;
    }
    if (
      !pending.size &&
      message?.tool_calls === undefined &&
      textMessage(message)
    ) {
      normalized.push({
        role: message.role,
        content: safeContent(message.content),
      });
      continue;
    }
    return null;
  }
  return pending.size ? null : normalized;
}

function safeContent(content) {
  return Array.isArray(content)
    ? content.map(({ text }) => ({ type: "text", text }))
    : (content ?? null);
}

function outputLimit(messages) {
  // The adapter puts the budget marker in its system prompt. Reviewed source
  // text travels in a user message and can never select this limit.
  const marker = "Momentum response budget: coordinator.";
  return messages.some(({ role, content }) => {
    if (role !== "system") return false;
    const text =
      typeof content === "string"
        ? content
        : content.map((part) => part.text).join("\n");
    return text.split(/\r?\n/).includes(marker);
  })
    ? 3072
    : 1024;
}

async function readRequest(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > REQUEST_LIMIT) throw new Error("Request too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function limitResponse() {
  let size = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > RESPONSE_LIMIT) done(new Error("Response too large."));
      else done(null, chunk);
    },
  });
}

export function createGoGateway(key, fetcher = fetch, options = {}) {
  if (!/^oc_sk_[A-Za-z0-9_-]{16,180}$/.test(key))
    throw new Error("OpenCode Go has no usable credential.");

  const headers = {
    authorization: "Bearer " + key,
    "user-agent": "Momentum-OpenCode/1.19.3",
  };
  let busy = false;
  let catalogUntil = 0;
  let catalogCheck;
  const toolsEnabled =
    options.enableTools === true ||
    (options.enableTools === undefined &&
      process.env.MOMENTUM_ENABLE_OPENCODE_GO_TOOLS === "1");
  const toolSessions = new Map();

  function checkCatalog() {
    if (Date.now() < catalogUntil) return true;
    catalogCheck ??= (async () => {
      try {
        const upstream = await fetcher(BASE + "/v1/models", {
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(2000),
        });
        if (!upstream.ok) {
          await upstream.body?.cancel();
          return false;
        }
        const body = await upstream.json();
        const available =
          Array.isArray(body.data) && body.data.some(({ id }) => id === MODEL);
        if (available) catalogUntil = Date.now() + 60_000;
        return available;
      } catch {
        return false;
      } finally {
        catalogCheck = undefined;
      }
    })();
    return catalogCheck;
  }

  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      response.writeHead((await checkCatalog()) ? 204 : 503).end();
      return;
    }
    if (request.method === "GET" && request.url === "/health/crew-tools") {
      response.writeHead(toolsEnabled ? 204 : 503).end();
      return;
    }
    const binding = request.url?.match(
      /^\/crew-sessions\/(ses[A-Za-z0-9_-]{1,100})$/,
    );
    if (binding && toolsEnabled) {
      const id = binding[1];
      if (request.method === "DELETE") {
        toolSessions.delete(id);
        response.writeHead(204).end();
        return;
      }
      if (request.method === "PUT") {
        const now = Date.now();
        for (const [key, deadline] of toolSessions)
          if (deadline <= now) toolSessions.delete(key);
        if (toolSessions.size >= 8 || toolSessions.has(id)) {
          response.writeHead(409).end();
          return;
        }
        toolSessions.set(id, now + 120_000);
        response.writeHead(204).end();
        return;
      }
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const session = request.headers["x-opencode-session"];
    if (
      typeof session !== "string" ||
      !/^ses[A-Za-z0-9_-]{1,100}$/.test(session)
    ) {
      response.writeHead(400).end();
      return;
    }
    if (busy) {
      response.writeHead(429).end();
      return;
    }
    busy = true;
    const disconnect = new AbortController();
    response.once("close", () => disconnect.abort());
    try {
      const body = await readRequest(request).catch(() => null);
      const hasTools = Array.isArray(body?.tools) && body.tools.length > 0;
      const allowTools =
        toolsEnabled && (toolSessions.get(session) ?? 0) > Date.now();
      const messages = Array.isArray(body?.messages)
        ? normalizeMessages(body.messages, allowTools)
        : null;
      if (
        body?.model !== MODEL ||
        !messages ||
        (body.tools !== undefined && !Array.isArray(body.tools)) ||
        (hasTools && (!allowTools || !validToolSchema(body.tools)))
      ) {
        response.writeHead(400).end();
        return;
      }
      const upstream = await fetcher(BASE + "/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          ...headers,
          "x-opencode-session": session,
          "content-type": "application/json",
        },
        redirect: "error",
        signal: AbortSignal.any([
          disconnect.signal,
          AbortSignal.timeout(110_000),
        ]),
        body: JSON.stringify({
          model: MODEL,
          messages,
          ...(hasTools ? { tools: [TOOL_SCHEMA] } : {}),
          max_tokens: outputLimit(messages),
          temperature: 0.1,
          stream: true,
          stream_options: { include_usage: true },
        }),
      });
      if (
        !upstream.ok ||
        !upstream.body ||
        !upstream.headers.get("content-type")?.startsWith("text/event-stream")
      ) {
        await upstream.body?.cancel();
        response.writeHead(upstream.status === 429 ? 429 : 502).end();
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      await pipeline(
        Readable.fromWeb(upstream.body),
        limitResponse(),
        response,
      );
    } catch {
      if (response.headersSent) response.destroy();
      else if (!response.destroyed) response.writeHead(502).end();
    } finally {
      busy = false;
    }
  }).setTimeout(120_000);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const key = readFileSync("/run/secrets/opencode_go", "utf8").trim();
    createGoGateway(key).listen(8080, "0.0.0.0");
  } catch {
    console.error("OpenCode Go gateway requires its private credential file.");
    process.exitCode = 1;
  }
}
