import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const BASE = "https://opencode.ai/inference/go";
const MODEL = "deepseek-v4.1-flash";
const REQUEST_LIMIT = 128 * 1024;
const RESPONSE_LIMIT = 512 * 1024;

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

export function createGoGateway(key, fetcher = fetch) {
  if (!/^oc_sk_[A-Za-z0-9_-]{16,180}$/.test(key))
    throw new Error("OpenCode Go has no usable credential.");

  const headers = {
    authorization: "Bearer " + key,
    "user-agent": "Momentum-OpenCode/1.19.3",
  };
  let busy = false;
  let catalogUntil = 0;
  let catalogCheck;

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
      if (
        body?.model !== MODEL ||
        !Array.isArray(body.messages) ||
        !body.messages.every(textMessage) ||
        (body.tools !== undefined &&
          (!Array.isArray(body.tools) || body.tools.length))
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
          messages: body.messages.map(({ role, content }) => ({
            role,
            content:
              typeof content === "string"
                ? content
                : content.map(({ text }) => ({ type: "text", text })),
          })),
          max_tokens: outputLimit(body.messages),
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
