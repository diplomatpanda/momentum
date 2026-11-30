import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("Library Notes and Archived filters expose seeded acceptance fields", async ({
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Library acceptance checks use one local disposable database.",
  );
  const requestId = () => crypto.randomUUID();
  const title = `M20 seeded ${requestId()}`;
  const created = await request.post("/api/library", {
    data: {
      requestId: requestId(),
      text: `# Heading\nA highlighted ${title} passage`,
      context: "Seeded context",
      tags: ["alpha", "beta"],
      noteSubtype: "resource",
    },
  });
  expect(created.status()).toBe(201);
  const item = (await created.json()).item as { id: string; version: number };

  const all = await request.get("/api/library/cards", {
    params: { kind: "note" },
  });
  expect(all.status()).toBe(200);
  const counts = (await all.json()).subtypeCounts as Record<string, number>;
  expect(counts.resource).toBeGreaterThanOrEqual(1);

  const matched = await request.get("/api/library/cards", {
    params: new URLSearchParams(
      `kind=note&tag=alpha&tag=beta&tagMode=all&q=${encodeURIComponent(title)}`,
    ),
  });
  expect(matched.status()).toBe(200);
  const matchedBody = await matched.json();
  expect(
    matchedBody.items.some((entry: { id: string }) => entry.id === item.id),
  ).toBe(true);
  expect(
    matchedBody.items.find((entry: { id: string }) => entry.id === item.id),
  ).toHaveProperty("searchSnippet");

  const archived = await request.patch(`/api/library/${item.id}`, {
    data: { version: item.version, status: "archived" },
  });
  expect(archived.ok()).toBeTruthy();
  const month = new Date().toISOString().slice(0, 7);
  const archivedPage = await request.get("/api/library/cards", {
    params: { status: "archived", archiveMonth: month, q: title },
  });
  expect(archivedPage.status()).toBe(200);
  expect(
    (await archivedPage.json()).items.some(
      (entry: { id: string }) => entry.id === item.id,
    ),
  ).toBe(true);
});

test("Library normal entry point exposes Notes and Archived controls", async ({
  page,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the local Library entry point.");
  await page.goto("/library?view=notes");
  await expect(page.getByLabel("Has unresolved links")).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Tags" })).toBeVisible();
  await expect(page.getByLabel("Match tags")).toBeVisible();
  await page.goto("/library?status=archived");
  await expect(page.getByLabel("Archive month")).toBeVisible();
  await expect(page.getByLabel("Original type")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Select items" }),
  ).toBeVisible();
});
