import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("Markdown reading preserves line and heading destinations without loading remote images", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the disposable note workspace.");
  const imageUrl = "https://images.example.test/note-preview.png";
  let imageRequested = false;
  await page.route(imageUrl, (route) => {
    imageRequested = true;
    return route.abort();
  });
  const markdown = [
    "# Field notes",
    "",
    "First line of the paragraph.",
    "Second line of the paragraph.",
    "",
    "- A list item",
    "  with a continuation",
    "",
    "```text",
    "example code",
    "```",
    "",
    `![Archived figure](${imageUrl})`,
    "",
    "<aside>Raw HTML stays inert</aside>",
    "",
    "A bare link (https://example.test/plain-link), www.example.test and https://example.test/Function_(math).",
    "",
    "`https://example.test/code` and [https://example.test/label](https://example.test/destination).",
  ].join("\n");
  const saved = await request.post("/api/library", {
    data: { requestId: crypto.randomUUID(), text: markdown },
  });
  expect(saved.status()).toBe(201);
  const { item } = await saved.json();
  await page.goto(`/library/${item.id}#source-line-4`);

  const body = page.locator("#note-body");
  await expect(
    body.getByRole("heading", { name: "Field notes", level: 2 }),
  ).toBeVisible();
  await expect(body.locator(".note-source-anchor").first()).toHaveAttribute(
    "id",
    "source-line-1",
  );
  await expect(body.locator("h2 #note-heading-1")).toHaveCount(1);
  await expect(body.locator("h2 #source-line-1")).toHaveCount(1);
  await expect(
    body.locator("p").filter({ has: page.locator("#source-line-4") }),
  ).toContainText("Second line");
  await expect(
    body.getByRole("link", { name: "https://example.test/plain-link" }),
  ).toHaveAttribute("href", "https://example.test/plain-link");
  await expect(
    body.getByRole("link", { name: "www.example.test" }),
  ).toHaveAttribute("href", "https://www.example.test");
  await expect(
    body.getByRole("link", { name: "https://example.test/Function_(math)" }),
  ).toHaveAttribute("href", "https://example.test/Function_(math)");
  await expect(
    body.getByRole("link", { name: "https://example.test/label" }),
  ).toHaveAttribute("href", "https://example.test/destination");
  await expect(
    body.getByRole("link", { name: "https://example.test/code" }),
  ).toHaveCount(0);
  await expect(
    body.locator("li").filter({ has: page.locator("#source-line-7") }),
  ).toContainText("with a continuation");
  await expect(
    body.locator("pre").filter({ has: page.locator("#source-line-10") }),
  ).toContainText("example code");
  await expect(body.getByText("Archived figure")).toBeVisible();
  await expect(body.locator("img, aside")).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Copy note links" }),
  ).toHaveCount(0);
  expect(imageRequested).toBe(false);
});

test("switching between formatted and source views preserves untouched Markdown", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the disposable note workspace.");
  const markdown = "\n# Editing example\n\n   A note with **bold** text.\n";
  const saved = await request.post("/api/library", {
    data: { requestId: crypto.randomUUID(), text: markdown },
  });
  expect(saved.status()).toBe(201);
  const { item } = await saved.json();
  await page.goto("/library/" + item.id);
  await page
    .getByRole("button", { name: "Edit note text", exact: true })
    .click();
  await expect(page.locator(".markdown-note-content")).toBeVisible();
  await page.getByRole("button", { name: "Source", exact: true }).click();
  await expect(page.locator("textarea.markdown-note-source")).toHaveValue(
    markdown,
  );
  await page.getByRole("button", { name: "Formatted", exact: true }).click();
  await expect(page.locator(".markdown-note-content")).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Edit note text", exact: true }),
  ).toBeVisible();
  const retrieved = await request.get("/api/library/" + item.id);
  expect((await retrieved.json()).item).toMatchObject({
    version: item.version,
    body: markdown,
  });
});
