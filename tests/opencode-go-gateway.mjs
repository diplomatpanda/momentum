import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createGoGateway } from "../ops/opencode/go-gateway.mjs";

const fakeKey = "oc_sk_fixture_not_a_secret";

async function fixture(t, fetcher, options) {
  const gateway = createGoGateway(fakeKey, fetcher, options);
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => gateway.close());
  return "http://127.0.0.1:" + gateway.address().port;
}

const draft = {
  model: "deepseek-v4.1-flash",
  messages: [{ role: "user", content: "Synthetic notes." }],
};

function submit(base, body, session = "ses_fixture") {
  return fetch(base + "/v1/chat/completions", {
    method: "POST",
    headers: { "x-opencode-session": session },
    body: JSON.stringify(body),
  });
}

test("Go gateway forwards a bounded inference request to the documented endpoint", async (t) => {
  const base = await fixture(t, async (url, options) => {
    assert.equal(
      url,
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
    );
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, "Bearer " + fakeKey);
    assert.equal(options.headers["x-opencode-session"], "ses_fixture");
    assert.deepEqual(JSON.parse(options.body), {
      ...draft,
      max_tokens: 1024,
      temperature: 0.1,
      stream: true,
      stream_options: { include_usage: true },
    });
    return new Response("data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const response = await submit(base, {
    ...draft,
    max_tokens: 99999,
    upstream: "https://example.invalid",
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "data: [DONE]\n\n");
});

test("Only the Coordinator system instruction selects the higher response limit", async (t) => {
  const limits = [];
  const base = await fixture(t, async (_url, request) => {
    limits.push(JSON.parse(request.body).max_tokens);
    return new Response("data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const marker = "Momentum response budget: coordinator.";
  const source = {
    role: "user",
    content: "Synthetic notes\n" + marker,
  };
  for (const messages of [
    [source],
    [{ role: "system", content: "Guide direction" }, source],
    [{ role: "system", content: "Coordinator direction\n" + marker }, source],
  ]) {
    const response = await submit(base, {
      ...draft,
      messages,
      max_tokens: 99999,
    });
    assert.equal(response.status, 200);
    await response.text();
  }
  assert.deepEqual(limits, [1024, 1024, 3072]);
});

test("Go gateway rejects tools, other models, invalid sessions and proxy routes", async (t) => {
  let calls = 0;
  const base = await fixture(t, async () => {
    calls++;
    return new Response("Unexpected call", { status: 500 });
  });
  assert.equal((await fetch(base + "/v1/models")).status, 404);
  assert.equal(
    (await submit(base, { ...draft, model: "another-model" })).status,
    400,
  );
  assert.equal(
    (await submit(base, { ...draft, tools: [{ name: "write" }] })).status,
    400,
  );
  assert.equal(
    (
      await submit(base, {
        ...draft,
        messages: [{ role: "user", content: [{ type: "image_url" }] }],
      })
    ).status,
    400,
  );
  assert.equal((await submit(base, draft, "unrelated-id")).status, 400);
  assert.equal(calls, 0);
});

test("Go gateway forwards only the reviewed search tool conversation when enabled", async (t) => {
  let forwarded;
  const base = await fixture(
    t,
    async (_url, request) => {
      forwarded = JSON.parse(request.body);
      return new Response("data: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    },
    { enableTools: true },
  );
  const tools = [
    {
      type: "function",
      function: {
        name: "search_selected_library",
        description:
          "Search only the approved Library snapshots supplied to this run.",
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            query: { type: "string", minLength: 1, maxLength: 200 },
          },
          required: ["query"],
        },
      },
    },
  ];
  const messages = [
    { role: "user", content: "Find the note." },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_fixture",
          type: "function",
          function: {
            name: "search_selected_library",
            arguments: '{"query":"note"}',
          },
        },
      ],
    },
    {
      role: "tool",
      tool_call_id: "call_fixture",
      content: '[{"id":"item-1","title":"Note"}]',
    },
  ];
  assert.equal((await submit(base, { ...draft, messages, tools })).status, 400);
  assert.equal(
    (await fetch(base + "/crew-sessions/ses_fixture", { method: "PUT" }))
      .status,
    204,
  );
  const response = await submit(base, { ...draft, messages, tools });
  assert.equal(response.status, 200);
  await response.text();
  assert.deepEqual(forwarded.tools, tools);
  assert.deepEqual(forwarded.messages, messages);
  assert.equal(
    (await submit(base, { ...draft, messages, tools }, "ses_other")).status,
    400,
  );
  const mismatched = [
    ...messages.slice(0, -1),
    { ...messages.at(-1), tool_call_id: "unexpected" },
  ];
  assert.equal(
    (await submit(base, { ...draft, messages: mismatched, tools })).status,
    400,
  );
});

test("Go gateway rejects malformed reviewed tool conversations", async (t) => {
  const base = await fixture(
    t,
    async () => {
      throw new Error("must not forward");
    },
    { enableTools: true },
  );
  const response = await submit(base, {
    ...draft,
    tools: [{ type: "function", function: { name: "shell" } }],
  });
  assert.equal(response.status, 400);
});

test("Go gateway stops on missing secrets, unhealthy catalog or upstream errors", async (t) => {
  assert.throws(() => createGoGateway(""), /usable credential/);
  const base = await fixture(
    t,
    async () => new Response("Provider details", { status: 403 }),
  );
  assert.equal((await fetch(base + "/health")).status, 503);
  const response = await submit(base, draft);
  assert.equal(response.status, 502);
  assert.equal(await response.text(), "");
});

test(
  "A disconnected OpenCode client aborts its upstream inference request",
  { timeout: 5000 },
  async (t) => {
    const started = Promise.withResolvers();
    const aborted = Promise.withResolvers();
    const base = await fixture(t, async (_url, { signal }) => {
      signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      started.resolve();
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    });
    const client = new AbortController();
    const result = fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { "x-opencode-session": "ses_cancelled" },
      body: JSON.stringify(draft),
      signal: client.signal,
    });
    await started.promise;
    client.abort();
    await assert.rejects(result, { name: "AbortError" });
    await aborted.promise;
  },
);
