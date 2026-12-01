import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

test("retired Obsidian source-copy APIs return 410", async () => {
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    fsCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  const [list, detail, download] = await Promise.all([
    jiti.import("../app/api/library/vault/route.ts"),
    jiti.import("../app/api/library/vault/[id]/route.ts"),
    jiti.import("../app/api/library/vault/[id]/download/route.ts"),
  ]);
  const request = new Request("http://localhost/api/library/vault");
  const context = { params: Promise.resolve({ id: "legacy-source" }) };
  for (const response of [
    await list.GET(request),
    await detail.GET(request, context),
    await download.GET(request, context),
  ]) {
    assert.equal(response.status, 410);
    assert.match((await response.json()).error, /retired/i);
  }
});
