import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { pathToFileURL } from "node:url";

const BODY_LIMIT = 512 * 1024;
const REQUEST_LIMIT = 10 * 1024;
const DEADLINE_MS = 5000;
const SEARCH_DEADLINE_MS = 12_000;
const SEARCH_OUTPUT_LIMIT = 8_000;
const REDIRECTS = 2;
const reserved = new BlockList();
// IANA special-purpose address registries, plus IPv4 multicast/reserved.
for (const [address, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  reserved.addSubnet(address, bits, "ipv4");
for (const [address, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
])
  reserved.addSubnet(address, bits, "ipv6");
const unicast = new BlockList();
unicast.addSubnet("2000::", 3, "ipv6");

const messages = {
  invalid_url: "Use an approved HTTPS URL without credentials.",
  host_not_allowed: "This preview host is not approved.",
  private_address: "The source did not resolve to a permitted public address.",
  too_large: "The source exceeded the preview size limit.",
  unsupported_content: "The source did not return readable HTML or plain text.",
  timeout: "The source did not respond in time.",
  network_error: "The source could not be reached.",
  http_error: "The source returned an unavailable page.",
  busy: "Another preview is in progress. Try again.",
};

function failure(code) {
  return { ok: false, code, message: messages[code] };
}

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, "ipv4");
  return (
    family === 6 &&
    !address.includes("%") &&
    unicast.check(address, "ipv6") &&
    !reserved.check(address, "ipv6")
  );
}

export function previewTarget(source, allowedHosts) {
  let url;
  try {
    url = new URL(source);
  } catch {
    throw new Error("invalid_url");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    isIP(hostname) ||
    hostname.startsWith("[") ||
    [...url.searchParams.keys()].some((key) =>
      /token|key|secret|password|auth|credential|signature/i.test(key),
    )
  )
    throw new Error("invalid_url");
  // `*` is an explicit opt-in for any public HTTPS host. DNS resolution and
  // every redirect are still checked against the public-address boundary.
  if (!allowedHosts.has("*") && !allowedHosts.has(hostname))
    throw new Error("host_not_allowed");
  url.hostname = hostname;
  url.hash = "";
  return url;
}

function beforeAbort(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readBody(stream, limit, signal) {
  const length = Number(stream.headers["content-length"] ?? 0);
  if (length > limit) throw new Error("too_large");
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    signal.throwIfAborted();
    size += chunk.length;
    if (size > limit) throw new Error("too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function connect(url, address, signal) {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      {
        signal,
        method: "GET",
        headers: {
          accept: "text/html,text/plain;q=0.9",
          "accept-encoding": "identity",
        },
        agent: false,
        autoSelectFamily: false,
        family: address.family,
        servername: url.hostname,
        lookup: (_host, _options, callback) =>
          callback(null, address.address, address.family),
      },
      resolve,
    );
    outgoing.once("error", reject);
    outgoing.end();
  });
}

const entities = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: " ",
};
function text(value, limit) {
  return (
    value
      .replace(/<[^<>]{0,512}>/g, " ")
      .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, entity) => entities[entity])
      .replace(/[\s\u0000-\u001f\u007f]+/g, " ")
      .trim()
      .slice(0, limit) || null
  );
}

function readPreview(buffer, mime) {
  const body = buffer.toString("utf8");
  if (mime === "text/plain") return { title: null, excerpt: text(body, 800) };
  const head = body.slice(0, 64 * 1024).split(/<\/head\s*>/i, 1)[0];
  const title = head.match(/<title\b[^<>]{0,512}>([^<]{0,2048})</i)?.[1];
  for (const match of head.matchAll(/<meta\s+([^<>]{0,4096})>/gi)) {
    const attributes = new Map(
      Array.from(
        match[1].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
        ([, name, double, single]) => [name.toLowerCase(), double ?? single],
      ),
    );
    if (
      ["description", "og:description"].includes(
        attributes.get("name") ?? attributes.get("property"),
      )
    ) {
      return {
        title: text(title ?? "", 240),
        excerpt: text(attributes.get("content") ?? "", 800),
      };
    }
  }
  const paragraph = body.match(/<p\b[^<>]{0,512}>([^<]{1,2048})</i)?.[1];
  return { title: text(title ?? "", 240), excerpt: text(paragraph ?? "", 800) };
}

export async function fetchPublicPreview(
  source,
  allowedHosts,
  client,
  io = { lookup, connect },
) {
  const signal = AbortSignal.any([client, AbortSignal.timeout(DEADLINE_MS)]);
  try {
    let url = previewTarget(source, allowedHosts);
    for (let hop = 0; hop <= REDIRECTS; hop += 1) {
      signal.throwIfAborted();
      const addresses = await beforeAbort(
        io.lookup(url.hostname, { all: true }),
        signal,
      );
      if (
        !addresses.length ||
        addresses.some(({ address }) => !isPublicAddress(address))
      )
        return failure("private_address");
      const address =
        addresses.find(({ family }) => family === 4) ?? addresses[0];
      const response = await io.connect(url, address, signal);
      try {
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          if (
            hop === REDIRECTS ||
            typeof response.headers.location !== "string"
          )
            return failure("http_error");
          url = previewTarget(
            new URL(response.headers.location, url),
            allowedHosts,
          );
          continue;
        }
        if (response.statusCode !== 200) return failure("http_error");
        const mime = response.headers["content-type"]
          ?.split(";")[0]
          .trim()
          .toLowerCase();
        if (
          (mime !== "text/html" && mime !== "text/plain") ||
          ![undefined, "identity"].includes(
            response.headers["content-encoding"],
          )
        )
          return failure("unsupported_content");
        const buffer = await readBody(response, BODY_LIMIT, signal);
        return {
          ok: true,
          sourceUrl: source,
          finalUrl: url.href,
          ...readPreview(buffer, mime),
          contentSha256: createHash("sha256")
            .update(url.href)
            .update("\0")
            .update(buffer)
            .digest("hex"),
        };
      } finally {
        response.destroy();
      }
    }
  } catch (error) {
    if (signal.aborted) return failure("timeout");
    return failure(
      Object.hasOwn(messages, error?.message) ? error.message : "network_error",
    );
  }
  return failure("http_error");
}

/** Search through the fixed public Exa MCP endpoint; no caller URL is fetched. */
export async function searchPublicWeb(query, signal, fetcher = fetch) {
  const normalized = query
    .trim()
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .slice(0, 300);
  if (!normalized) return { ok: false, code: "invalid_query" };
  const bounded = AbortSignal.any([
    signal,
    AbortSignal.timeout(SEARCH_DEADLINE_MS),
  ]);
  try {
    const response = await fetcher("https://mcp.exa.ai/mcp", {
      method: "POST",
      redirect: "error",
      signal: bounded,
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search_exa",
          arguments: {
            query: normalized,
            type: "auto",
            numResults: 5,
            livecrawl: "fallback",
            contextMaxCharacters: SEARCH_OUTPUT_LIMIT,
          },
        },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { ok: false, code: "search_unavailable" };
    }
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, code: "search_unavailable" };
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 64 * 1024) {
          await reader.cancel();
          return { ok: false, code: "search_too_large" };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const raw = Buffer.concat(
      chunks.map((chunk) => Buffer.from(chunk)),
    ).toString("utf8");
    const payloads = raw.trim().startsWith("{")
      ? [raw.trim()]
      : raw
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6));
    for (const payload of payloads) {
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }
      const output = parsed?.result?.content?.find(
        (part) => part?.type === "text" && typeof part.text === "string",
      )?.text;
      if (typeof output === "string" && output.trim()) {
        const boundedOutput = output.trim().slice(0, SEARCH_OUTPUT_LIMIT);
        return {
          ok: true,
          query: normalized,
          output: boundedOutput,
          contentSha256: createHash("sha256")
            .update(normalized)
            .update("\0")
            .update(boundedOutput)
            .digest("hex"),
        };
      }
    }
    return { ok: false, code: "search_unavailable" };
  } catch {
    return {
      ok: false,
      code: bounded.aborted ? "search_timeout" : "search_unavailable",
    };
  }
}

export function createPreviewServer(
  allowedHosts,
  fetchPreview = fetchPublicPreview,
  searchWeb = searchPublicWeb,
) {
  let busy = false;
  return createServer(
    { requestTimeout: SEARCH_DEADLINE_MS + 2000, headersTimeout: 3000 },
    async (incoming, response) => {
      const send = (status, result) => {
        if (response.destroyed) return;
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify(result));
      };
      if (incoming.method === "GET" && incoming.url === "/health")
        return send(200, { status: "ok", preview: true, search: true });
      if (
        incoming.method !== "POST" ||
        (incoming.url !== "/preview" && incoming.url !== "/search")
      )
        return send(404, failure("invalid_url"));
      if (busy) return send(429, failure("busy"));
      busy = true;
      const client = new AbortController();
      response.once("close", () => client.abort());
      try {
        const raw = await readBody(incoming, REQUEST_LIMIT, client.signal);
        const payload = JSON.parse(raw.toString("utf8"));
        if (incoming.url === "/search") {
          if (
            typeof payload?.query !== "string" ||
            payload.query.trim().length < 1 ||
            payload.query.length > 300
          )
            return send(400, { ok: false, code: "invalid_query" });
          const result = await searchWeb(payload.query, client.signal);
          return send(result.ok ? 200 : 502, result);
        }
        if (typeof payload?.url !== "string")
          return send(400, failure("invalid_url"));
        const result = await fetchPreview(
          payload.url,
          allowedHosts,
          client.signal,
        );
        send(result.ok ? 200 : 422, result);
      } catch {
        send(400, failure("invalid_url"));
      } finally {
        busy = false;
      }
    },
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const allowedHosts = new Set(
    (process.env.MOMENTUM_PREVIEW_HOSTS ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
  );
  createPreviewServer(allowedHosts).listen(
    Number(process.env.PORT ?? 8080),
    "0.0.0.0",
  );
}
