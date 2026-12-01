import { expect, test } from "@playwright/test";
import {
  mutationEntityResponse,
  mutationError,
  mutationNotFound,
  readJsonBody,
} from "../lib/db/http";
import { WorkspaceError } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

test.describe("M27 mutation HTTP seams", () => {
  test("returns a 400-compatible null value for malformed JSON", async () => {
    const parsed = await readJsonBody(
      new Request("http://momentum.test/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );

    expect(parsed).toBeNull();
  });

  test("bounds declared and streamed JSON at the byte limit", async () => {
    const source = "http://momentum.test/api/projects";
    const body = '{"title":"é"}';
    const bytes = new TextEncoder().encode(body);
    const split = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 5));
        controller.enqueue(bytes.slice(5));
        controller.close();
      },
    });
    const chunked = new Request(source, {
      method: "POST",
      body: split,
      duplex: "half",
    } as RequestInit);
    expect((await readJsonBody(chunked, bytes.length - 1)).status).toBe(413);
    expect(
      await readJsonBody(
        new Request(source, { method: "POST", body }),
        bytes.length,
      ),
    ).toEqual({ title: "é" });
    const declared = new Request(source, {
      method: "POST",
      headers: { "content-length": "999" },
      body: "{}",
    });
    expect((await readJsonBody(declared, 10)).status).toBe(413);
  });

  test("shares success, conflict, and not-found response envelopes", async () => {
    const success = mutationEntityResponse({
      key: "project",
      value: { id: "project-1", version: 2 },
      conflict: false,
      conflictMessage: "This project changed. Review the current version.",
    });
    expect(success.status).toBe(200);
    expect(await success.json()).toEqual({
      project: { id: "project-1", version: 2 },
    });

    const conflict = mutationEntityResponse({
      key: "item",
      value: { id: "item-1", version: 4 },
      conflict: true,
      conflictMessage: "This library item changed.",
      reason: "Restore this item before editing it.",
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({
      error: "Restore this item before editing it.",
      item: { id: "item-1", version: 4 },
    });

    const missing = mutationNotFound("Quest not found.");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Quest not found." });
  });

  test("maps storage failures and WorkspaceError statuses without leaking details", async () => {
    const library = mutationError(new Error("database details"), "library");
    expect(library.status).toBe(503);
    expect(library.headers.get("cache-control")).toBe("no-store");
    expect(await library.json()).toEqual({
      error: "Library unavailable. Try again in a moment.",
    });

    const workspace = mutationError(new Error("database details"), "workspace");
    expect(workspace.status).toBe(503);
    expect(workspace.headers.get("cache-control")).toBe("no-store");
    expect(await workspace.json()).toEqual({
      error: "Workspace unavailable. Try again in a moment.",
    });

    const notFound = mutationError(
      new WorkspaceError("Project not found.", 404),
      "workspace",
    );
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: "Project not found." });

    const retry = mutationError(new WorkspaceError("Busy.", 429), "workspace");
    expect(retry.status).toBe(429);
    expect(retry.headers.get("retry-after")).toBe("2");
    expect(await retry.json()).toEqual({ error: "Busy." });
  });
});

const updates = [
  [
    "projects",
    "Provide a valid project update and version.",
    "Project not found.",
  ],
  ["quests", "Provide a valid quest update and version.", "Quest not found."],
  [
    "library",
    "Provide the current integer item version.",
    "Library item not found",
  ],
] as const;

for (const [collection, invalid, missing] of updates) {
  test(`${collection} keeps malformed, forbidden, and missing updates distinct`, async ({
    request,
    baseURL,
  }) => {
    test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
    const url = `/api/${collection}/${crypto.randomUUID()}`;
    const malformed = await request.patch(url, {
      headers: { "content-type": "application/json" },
      data: "{",
    });
    expect(malformed.status()).toBe(400);
    expect(await malformed.json()).toEqual({ error: invalid });
    const denied = await request.patch(url, {
      headers: { origin: "https://unrelated.example" },
      data: { version: 1 },
    });
    expect(denied.status()).toBe(403);
    expect(await denied.json()).toEqual({
      error: "Cross-origin writes are not allowed.",
    });
    const absent = await request.patch(url, {
      data:
        collection === "library"
          ? { version: 1, status: "active" }
          : { version: 1 },
    });
    expect(absent.status()).toBe(404);
    expect(await absent.json()).toEqual({ error: missing });
  });
}

test("Library item updates require JSON content type", async ({
  request,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const response = await request.patch(`/api/library/${crypto.randomUUID()}`, {
    headers: { "content-type": "text/plain" },
    data: '{"version":1}',
  });
  expect(response.status()).toBe(400);
  expect(await response.json()).toEqual({
    error: "Send a JSON library update.",
  });
});
