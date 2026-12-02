import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

async function createNote(
  request: APIRequestContext,
  text: string,
  context = "",
) {
  const response = await request.post("/api/library", {
    data: { requestId: randomUUID(), text, context },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as {
    id: string;
    version: number;
  };
}

test("activates title, note text, and tags into one shared draft", async ({
  page,
  request,
}) => {
  const item = await createNote(
    request,
    "A note that can be edited in place.",
    "Initial context",
  );
  try {
    await page.goto(`/library/${item.id}`);

    await page
      .getByRole("button", { name: "Edit title", exact: true })
      .press("Enter");
    const title = page.getByLabel("Title", { exact: true });
    await expect(title).toBeFocused();
    await title.fill("An updated inline title");
    await expect(
      page.getByRole("button", { name: "Edit note text", exact: true }),
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Edit note text", exact: true })
      .click();
    const body = page.locator(".markdown-note-content");
    await expect(body).toBeFocused();
    await body.fill("Updated **Markdown** body");
    await expect(title).toHaveValue("An updated inline title");

    const tags = page.getByLabel("Tags", { exact: true });
    await expect(tags).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add tag", exact: true }),
    ).toBeVisible();
    await tags.fill("field notes");
    await page.getByRole("button", { name: "Add tag", exact: true }).click();
    await expect(body).toBeVisible();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(
      page.getByRole("heading", {
        name: "An updated inline title",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator("#note-body")).toContainText("Markdown");
    await expect(
      page.getByRole("button", { name: "Remove tag field notes", exact: true }),
    ).toBeVisible();

    await page.reload();
    await expect(
      page.getByRole("heading", {
        name: "An updated inline title",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator("#note-body")).toContainText("Markdown");
    await expect(
      page.getByRole("button", { name: "Remove tag field notes", exact: true }),
    ).toBeVisible();
    for (const name of [
      "Edit details",
      "Reading mode",
      "Review this week",
      "Make task",
    ]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
        0,
      );
    }
    for (const label of [
      "Context",
      "Review stage (optional)",
      "Review priority (1–999, optional)",
    ]) {
      await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
    }
  } finally {
    await request.delete(`/api/library/${item.id}`);
  }
});

test("only ordinary note text activates the body editor", async ({
  page,
  request,
}) => {
  const item = await createNote(
    request,
    "A plain paragraph before the reference.\n\nA paragraph with [a reference](https://example.test/reference).",
  );
  try {
    await page.goto(`/library/${item.id}`);
    const rendered = page.locator("#note-body");
    const editor = page.locator(".markdown-note-content");
    await expect(editor).toHaveCount(0);

    const paragraph = rendered.locator("p").first();
    await paragraph.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await paragraph.dispatchEvent("click");
    await expect(editor).toHaveCount(0);

    const link = rendered.getByRole("link", { name: "a reference" });
    await link.evaluate((element) => {
      element.addEventListener("click", (event) => event.preventDefault(), {
        once: true,
      });
    });
    await link.click();
    await expect(editor).toHaveCount(0);

    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await paragraph.click();
    await expect(editor).toBeVisible();
  } finally {
    await request.delete(`/api/library/${item.id}`);
  }
});

test("archived notes remain readable and have no inline editing controls", async ({
  page,
  request,
}) => {
  const item = await createNote(request, "Archive keeps this note readable.");
  try {
    await page.goto(`/library/${item.id}`);
    await expect(page.getByLabel("Tags", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add tag", exact: true }),
    ).toBeVisible();
    for (const name of [
      "Edit details",
      "Reading mode",
      "Review this week",
      "Make task",
    ]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
        0,
      );
    }
    for (const label of [
      "Context",
      "Review stage (optional)",
      "Review priority (1–999, optional)",
    ]) {
      await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
    }
    await expect
      .poll(() =>
        page.locator("main").evaluate((main) => {
          const body = main.querySelector("#note-body");
          const archive = main.querySelector(
            "footer.library-note-footer button",
          );
          return Boolean(
            body &&
            archive &&
            body.compareDocumentPosition(archive) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          );
        }),
      )
      .toBe(true);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.locator("#note-body")).toContainText("readable");
    await expect
      .poll(() =>
        page.locator("main").evaluate((main) => {
          const body = main.querySelector("#note-body");
          const restore = main.querySelector(
            "footer.library-note-footer button",
          );
          return Boolean(
            body &&
            restore &&
            body.compareDocumentPosition(restore) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          );
        }),
      )
      .toBe(true);
    for (const name of [
      "Edit title",
      "Edit note text",
      "Edit details",
      "Reading mode",
      "Review this week",
    ]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
        0,
      );
    }
  } finally {
    await request.delete(`/api/library/${item.id}`);
  }
});
