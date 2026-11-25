import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";

const {
  checkPublicWebResearchService,
  priorPublicWebResearch,
  searchPublicWeb,
} = await createJiti(fileURLToPath(import.meta.url)).import(
  "../lib/web-research.ts",
);

test("worker search uses the fixed isolated endpoint and verifies its bounded result", async () => {
  const previous = process.env.MOMENTUM_PREVIEW_URL;
  process.env.MOMENTUM_PREVIEW_URL = "http://preview-service:8080";
  try {
    let requestedUrl;
    let requestedBody;
    const query = "Garden notes";
    const output = "[Public guide](https://example.org/garden)";
    const contentSha256 = createHash("sha256")
      .update(query)
      .update("\0")
      .update(output)
      .digest("hex");
    const result = await searchPublicWeb(
      query,
      new AbortController().signal,
      async (url, options) => {
        requestedUrl = String(url);
        requestedBody = JSON.parse(options.body);
        return Response.json({ ok: true, query, output, contentSha256 });
      },
    );
    assert.equal(requestedUrl, "http://preview-service:8080/search");
    assert.deepEqual(requestedBody, { query });
    assert.deepEqual(result, { query, output, contentSha256 });
  } finally {
    if (previous === undefined) delete process.env.MOMENTUM_PREVIEW_URL;
    else process.env.MOMENTUM_PREVIEW_URL = previous;
  }
});

test("worker search rejects invalid or tampered results", async () => {
  const previous = process.env.MOMENTUM_PREVIEW_URL;
  process.env.MOMENTUM_PREVIEW_URL = "http://preview-service:8080";
  try {
    await assert.rejects(
      searchPublicWeb("Garden", new AbortController().signal, async () =>
        Response.json({
          ok: true,
          query: "Garden",
          output: "Tampered",
          contentSha256: "a".repeat(64),
        }),
      ),
      /invalid result/,
    );
    await assert.rejects(
      searchPublicWeb("Garden", new AbortController().signal, async () =>
        Response.json({ ok: false }, { status: 502 }),
      ),
      /unavailable/,
    );
  } finally {
    if (previous === undefined) delete process.env.MOMENTUM_PREVIEW_URL;
    else process.env.MOMENTUM_PREVIEW_URL = previous;
  }
});

test("readiness requires a responsive search-capable service", async () => {
  const previous = process.env.MOMENTUM_PREVIEW_URL;
  process.env.MOMENTUM_PREVIEW_URL = "http://preview-service:8080";
  try {
    assert.equal(
      await checkPublicWebResearchService(async (url, options) => {
        assert.equal(String(url), "http://preview-service:8080/health");
        assert.equal(options.redirect, "error");
        return Response.json({ status: "ok", search: true });
      }),
      true,
    );
    assert.equal(
      await checkPublicWebResearchService(async () =>
        Response.json({ status: "ok", search: false }),
      ),
      false,
    );
  } finally {
    if (previous === undefined) delete process.env.MOMENTUM_PREVIEW_URL;
    else process.env.MOMENTUM_PREVIEW_URL = previous;
  }
});

test("a completed durable search is reused and an interrupted one fails closed", () => {
  const query = "Garden";
  const output = "[Garden guide](https://example.org)";
  const contentSha256 = createHash("sha256")
    .update(query)
    .update("\0")
    .update(output)
    .digest("hex");
  assert.deepEqual(
    priorPublicWebResearch(query, [
      {
        type: "web_research_started",
        payload: { query },
      },
      {
        type: "web_research_completed",
        payload: { query, output, contentSha256 },
      },
    ]),
    {
      status: "reusable",
      result: { query, output, contentSha256 },
    },
  );
  assert.deepEqual(
    priorPublicWebResearch(query, [
      { type: "web_research_started", payload: { query } },
    ]),
    { status: "interrupted" },
  );
  assert.deepEqual(priorPublicWebResearch(query, []), { status: "new" });
});
