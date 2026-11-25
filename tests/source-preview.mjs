import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  fetchPublicPreview,
  isPublicAddress,
  previewTarget,
  searchPublicWeb,
  createPreviewServer,
} from "../ops/preview/server.mjs";

const hosts = new Set(["github.com", "developer.mozilla.org"]);
const source = "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API";
const ipv4 = { address: "1.1.1.1", family: 4 };
function reply(headers, pieces, statusCode = 200) {
  return Object.assign(
    Readable.from(pieces.map((chunk) => Buffer.from(chunk))),
    {
      headers,
      statusCode,
    },
  );
}
function preview(io, signal = new AbortController().signal) {
  return fetchPublicPreview(source, hosts, signal, {
    lookup: async () => [ipv4],
    ...io,
  });
}

test("preview targets deny unsupported hosts, credentials, and non-public addresses", () => {
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "192.0.2.1",
    "198.18.0.1",
    "100.64.0.1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "fd00::1",
    "2001:db8::1",
    "2002::1",
    "64:ff9b::a00:1",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress(ipv4.address), true);
  assert.equal(isPublicAddress("2606:4700::1111"), true);
  assert.throws(
    () => previewTarget("https://github.com.example.org/", hosts),
    /host_not_allowed/,
  );
  assert.throws(
    () => previewTarget("https://github.com/?access_token=fixture", hosts),
    /invalid_url/,
  );
  assert.throws(
    () => previewTarget("https://user:example@github.com/", hosts),
    /invalid_url/,
  );
});

test("preview pins the validated address and escapes to a bounded plain-text excerpt", async () => {
  const result = await preview({
    connect: async (url, address) => {
      assert.equal(url.href, source);
      assert.deepEqual(address, ipv4);
      return reply({ "content-type": "text/html; charset=utf-8" }, [
        '<head><title>IndexedDB</title><meta name="description" content="A &amp; B"></head>',
      ]);
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.title, "IndexedDB");
  assert.equal(result.excerpt, "A & B");
  assert.match(result.contentSha256, /^[a-f0-9]{64}$/);
});

test("an explicit wildcard permits any public HTTPS host and redirects", async () => {
  const wildcard = new Set(["*"]);
  assert.equal(
    previewTarget("https://any-public-site.example/article", wildcard).hostname,
    "any-public-site.example",
  );
  assert.throws(
    () => previewTarget("http://any-public-site.example/article", wildcard),
    /invalid_url/,
  );
  assert.throws(
    () => previewTarget("https://10.0.0.2/private", wildcard),
    /invalid_url/,
  );
});

test("public web search calls only the fixed provider with a bounded query", async () => {
  let request;
  const result = await searchPublicWeb(
    "  garden safety\n",
    new AbortController().signal,
    async (url, options) => {
      request = { url, options };
      return Response.json({
        result: {
          content: [{ type: "text", text: "[Guide](https://example.org)" }],
        },
      });
    },
  );
  assert.equal(request.url, "https://mcp.exa.ai/mcp");
  assert.deepEqual(JSON.parse(request.options.body).params.arguments, {
    query: "garden safety",
    type: "auto",
    numResults: 5,
    livecrawl: "fallback",
    contextMaxCharacters: 8000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.output, "[Guide](https://example.org)");
  assert.match(result.contentSha256, /^[a-f0-9]{64}$/);
});

test("isolated service exposes only its bounded search request shape", async () => {
  const server = createPreviewServer(
    new Set(),
    async () => assert.fail("Search must not fetch a caller URL."),
    async (query) => ({
      ok: true,
      query,
      output: "Public result",
      contentSha256: "e".repeat(64),
    }),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = server.address().port;
    const response = await fetch(`http://127.0.0.1:${port}/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "Garden notes" }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      query: "Garden notes",
      output: "Public result",
      contentSha256: "e".repeat(64),
    });
    const invalid = await fetch(`http://127.0.0.1:${port}/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "x".repeat(301) }),
    });
    assert.equal(invalid.status, 400);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve(undefined))),
    );
  }
});

test("an off-list redirect or an unsafe DNS answer is stopped before connecting", async () => {
  let calls = 0;
  const redirected = await preview({
    connect: async () => {
      calls++;
      return reply({ location: "https://other.example/private" }, [], 302);
    },
  });
  assert.equal(redirected.code, "host_not_allowed");
  assert.equal(calls, 1);
  const denied = await preview({
    lookup: async () => [ipv4, { address: "10.0.0.1", family: 4 }],
    connect: () => assert.fail("must not connect with mixed DNS answers"),
  });
  assert.equal(denied.code, "private_address");
});

test("preview bounds streamed bytes and releases a cancelled DNS lookup", async () => {
  const response = reply({ "content-type": "text/plain" }, [
    Buffer.alloc(512 * 1024),
    Buffer.from("x"),
  ]);
  assert.equal(
    (await preview({ connect: async () => response })).code,
    "too_large",
  );
  assert(response.destroyed);
  const client = new AbortController();
  const pending = preview(
    { lookup: () => new Promise(() => {}) },
    client.signal,
  );
  client.abort();
  assert.equal((await pending).code, "timeout");
});
