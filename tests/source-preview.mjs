import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  fetchPublicPreview,
  isPublicAddress,
  previewTarget,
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
