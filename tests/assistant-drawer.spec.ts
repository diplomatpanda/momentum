import { expect, test, type Page } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the local workspace UI.");
});

async function mockLibrary(page: Page) {
  await page.route("**/api/library/cards**", (route) =>
    route.fulfill({
      json: { items: [], nextCursor: null, total: 0, subtypeCounts: {} },
    }),
  );
}

test("assistant sends current context and requires explicit task approval", async ({
  page,
}) => {
  await mockLibrary(page);
  let turnPolls = 0;
  const submissions: unknown[] = [];
  await page.route("**/api/assistant**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      const url = new URL(request.url());
      if (url.searchParams.has("path")) {
        await route.fulfill({
          json: {
            context: { label: "Library", canCreateTasks: true },
          },
        });
        return;
      }
      turnPolls += 1;
      await route.fulfill({
        json: {
          turn: {
            id: url.searchParams.get("id"),
            status: "completed",
            reply: "Here is a focused next step.",
            tasks: [
              { title: "First proposed task", notes: "Do the first thing." },
              { title: "Second proposed task", notes: "Then do the second." },
            ],
          },
        },
      });
      return;
    }
    const payload = request.postDataJSON() as { action?: string };
    if (payload.action === "send") {
      submissions.push(payload);
      await route.fulfill({
        json: { turn: { id: "turn-1", status: "queued" } },
      });
      return;
    }
    await route.fulfill({
      json: {
        turn: {
          id: "turn-1",
          status: "completed",
          reply: "Here is a focused next step.",
          tasks: [
            { title: "First proposed task", notes: "Do the first thing." },
            { title: "Second proposed task", notes: "Then do the second." },
          ],
          applied: true,
        },
      },
    });
  });

  await page.goto("/library");
  await page
    .getByRole("button", { name: "Ask assistant", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Assistant" });
  await expect(dialog.getByText("Library", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText(
      "Your prompt and this page context are sent to OpenCode Go.",
      {
        exact: true,
      },
    ),
  ).toBeVisible();

  await dialog
    .getByLabel("Ask the assistant", { exact: true })
    .fill("What next?");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(dialog.getByText("Here is a focused next step.")).toBeVisible();
  await expect.poll(() => turnPolls).toBeGreaterThan(0);
  await expect(
    dialog.getByRole("button", { name: "Create 2 tasks", exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Create 2 tasks", exact: true })
    .click();
  await expect(
    dialog.getByText("Tasks created.", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByLabel("Ask the assistant", { exact: true })
    .fill("What comes after that?");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => submissions.length).toBe(2);
  expect(submissions[1]).toMatchObject({
    path: "/library",
    message: "What comes after that?",
    history: [
      { role: "user", text: "What next?" },
      { role: "assistant", text: "Here is a focused next step." },
    ],
  });
});

test("assistant control and dialog fit a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mockLibrary(page);
  await page.route("**/api/assistant?path=*", (route) =>
    route.fulfill({
      json: { context: { label: "Library", canCreateTasks: false } },
    }),
  );
  await page.goto("/library");
  const opener = page.getByRole("button", {
    name: "Ask assistant",
    exact: true,
  });
  await expect(opener).toBeVisible();
  expect((await opener.boundingBox())?.width).toBeGreaterThanOrEqual(40);
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Assistant" });
  await expect(dialog).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
});
