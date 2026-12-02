import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("edits formatted notes with emphasis, links, and code", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the disposable note workspace.");
  const saved = await request.post("/api/library", {
    data: { requestId: crypto.randomUUID(), text: "Formatting example" },
  });
  expect(saved.status()).toBe(201);
  const { item } = await saved.json();
  await page.goto("/library/" + item.id);
  await page
    .getByRole("button", { name: "Edit note text", exact: true })
    .click();
  const editable = page.locator(".markdown-note-content");
  await expect(editable).toHaveAccessibleName("Note text");
  await expect(editable).toBeFocused();
  await editable.fill("Formatted text");
  await editable.press("Control+a");
  await page.getByLabel("Bold", { exact: true }).click();
  await expect(editable.locator("strong")).toHaveText("Formatted text");
  await editable.press("Control+a");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  await page
    .getByRole("dialog")
    .locator('input[name="url"]')
    .fill("https://example.test/reference");
  await page.getByRole("button", { name: "Set URL", exact: true }).click();
  await expect(
    editable.getByRole("link", { name: "Formatted text" }),
  ).toHaveAttribute("href", "https://example.test/reference");

  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await editable.evaluate((element) => {
    element.focus();
    const selection = window.getSelection();
    selection?.selectAllChildren(element);
    selection?.collapseToEnd();
  });
  await editable.press("End");
  await editable.press("Enter");
  await page
    .getByRole("button", { name: "Insert Code Block", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Code block", exact: true })
    .fill("sample code");
  await expect(
    editable.getByRole("link", { name: "Formatted text" }),
  ).toBeVisible();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  for (const width of [320, 393, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const toolbar = page.locator(".mdxeditor-toolbar");
    await expect
      .poll(() =>
        toolbar.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      )
      .toBe(true);
  }
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Edit note text", exact: true }),
  ).toBeVisible();
  await page.reload();
  const rendered = page.locator("#note-body");
  await expect(rendered.locator("strong")).toHaveText("Formatted text");
  await expect(
    rendered.getByRole("link", { name: "Formatted text" }),
  ).toHaveAttribute("href", "https://example.test/reference");
  await expect(rendered.locator("pre")).toContainText("sample code");
  const retrieved = await request.get("/api/library/" + item.id);
  expect((await retrieved.json()).item.body).toContain("```text\nsample code");
});

test("falls back to original source for unsupported Markdown", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the disposable note workspace.");
  const markdown =
    "Legacy note\n\n![Imported figure](https://example.test/figure.png)\n";
  const saved = await request.post("/api/library", {
    data: { requestId: crypto.randomUUID(), text: markdown },
  });
  expect(saved.status()).toBe(201);
  const { item } = await saved.json();
  await page.goto("/library/" + item.id);
  await page
    .getByRole("button", { name: "Edit note text", exact: true })
    .click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Source mode",
  );
  const source = page.locator("textarea.markdown-note-source");
  await expect(source).toHaveValue(markdown);
  await source.fill(markdown + "\nEdited source.\n");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator("#note-body")).toContainText("Edited source.");
  await expect
    .poll(async () => {
      const retrieved = await request.get("/api/library/" + item.id);
      return (await retrieved.json()).item.body;
    })
    .toBe(markdown + "\nEdited source.\n");
});
