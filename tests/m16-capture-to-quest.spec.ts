import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Item = { id: string; title: string; status: string; version: number };
type Quest = { id: string; title: string; sourceItemId: string | null };

async function archiveItem(request: APIRequestContext, item: Item) {
  const current = (await (await request.get(`/api/library/${item.id}`)).json())
    .item as Item;
  if (current.status === "archived") return;
  await request.patch(`/api/library/${item.id}`, {
    data: { version: current.version, status: "archived" },
  });
}

async function expectNoOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

test.describe("M16-02 capture to task", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run capture-to-quest tests on a disposable local database.",
    );
  });

  test("opens a source-linked task draft without writing until save", async ({
    page,
    request,
  }) => {
    const sourceUrl = `https://example.test/m16-direct-${crypto.randomUUID()}`;
    let item: Item | undefined;
    try {
      await page.goto("/?capture=1");
      await page.getByLabel("Text or URL").fill(sourceUrl);
      await page.getByRole("radio", { name: "Note", exact: true }).check();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByRole("link", { name: "Open saved item" }),
      ).toBeVisible();
      const listed = await request.get(
        `/api/library?q=${encodeURIComponent(sourceUrl)}`,
      );
      expect(listed.ok()).toBeTruthy();
      item = ((await listed.json()).items as Item[]).find(
        (candidate) => candidate.status === "active",
      );
      expect(item).toBeDefined();

      await expect(page.getByRole("link", { name: "Make task" })).toBeVisible();
      await page.getByRole("link", { name: "Make task" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/quests\\?new=quest&sourceItemId=${item!.id}$`),
      );
      const dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue(
        item!.title,
      );
      await expect(
        dialog.getByRole("combobox", { name: "Project", exact: true }),
      ).toHaveValue("");
      await expect(dialog.getByText("Source attached:")).toBeVisible();
      await expect(
        dialog.locator(`a[href="/library/${item!.id}"]`),
      ).toBeVisible();
      const beforeSave = (await (await request.get("/api/quests")).json()) as {
        quests: Quest[];
      };
      expect(
        beforeSave.quests.some(
          (candidate) => candidate.sourceItemId === item!.id,
        ),
      ).toBe(false);

      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole("heading", { name: "Tasks", exact: true }),
      ).toBeFocused();
      await page.goto(`/quests?new=quest&sourceItemId=${item!.id}`);
      await page
        .getByRole("dialog", { name: "New task" })
        .getByLabel("Title", { exact: true })
        .fill("Custom source task");
      await page
        .getByRole("dialog", { name: "New task" })
        .getByRole("button", {
          name: "Create task",
        })
        .click();
      await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]+$/);
      const quest = (
        await (
          await request.get(
            `/api/quests/${new URL(page.url()).pathname.split("/").pop()}`,
          )
        ).json()
      ).quest as Quest;
      expect(quest).toMatchObject({
        title: "Custom source task",
        sourceItemId: item!.id,
      });
      const retained = (
        await (await request.get(`/api/library/${item!.id}`)).json()
      ).item as Item;
      expect(retained).toMatchObject({ id: item!.id, title: item!.title });

      const retry = await request.post(`/api/library/${item!.id}/quest`, {
        data: { title: "Retry should reuse the source task", projectId: null },
      });
      expect(retry.status()).toBe(200);
      expect((await retry.json()).quest.id).toBe(quest.id);
      await expectNoOverflow(page);

      await archiveItem(request, item!);
      await page.goto(`/quests?new=quest&sourceItemId=${item!.id}`);
      await expect(
        page.getByRole("heading", { name: "Quest draft unavailable" }),
      ).toBeVisible();
      const issue = page.getByRole("region", {
        name: "Quest draft unavailable",
      });
      await expect(issue.getByRole("alert")).toContainText("archived");
      await page.goto(
        "/quests?new=quest&sourceItemId=00000000-0000-0000-0000-000000000000",
      );
      await expect(issue.getByRole("alert")).toContainText(
        "capture is unavailable",
      );
    } finally {
      if (item) await archiveItem(request, item);
    }
  });

  test("queued acknowledgment exposes the direct task action", async ({
    page,
    request,
  }) => {
    const sourceUrl = `https://example.test/m16-queued-${crypto.randomUUID()}`;
    let firstPost = true;
    let item: Item | undefined;
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() === "POST" && firstPost) {
        firstPost = false;
        await route.abort("internetdisconnected");
        return;
      }
      await route.continue();
    });
    try {
      await page.goto("/?capture=1");
      await page.getByLabel("Text or URL").fill(sourceUrl);
      await page.getByRole("radio", { name: "Note", exact: true }).check();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByText("Queued on this device", { exact: false }),
      ).toBeVisible();
      await page.unroute("**/api/library**");
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(
        page.getByRole("link", { name: "Open saved item" }),
      ).toBeVisible();
      const listed = await request.get(
        `/api/library?q=${encodeURIComponent(sourceUrl)}`,
      );
      item = ((await listed.json()).items as Item[]).find(
        (candidate) => candidate.status === "active",
      );
      expect(item).toBeDefined();
      await expect(page.getByRole("link", { name: "Make task" })).toBeVisible();
      await page.getByRole("link", { name: "Make task" }).click();
      await expect(
        page.getByRole("dialog", { name: "New task" }),
      ).toBeVisible();
    } finally {
      if (item) await archiveItem(request, item);
    }
  });

  test("canceling the draft keeps Undo available for the original capture", async ({
    page,
    request,
  }) => {
    const sourceText = `https://example.test/m16-undo-${crypto.randomUUID()}`;
    let item: Item | undefined;
    try {
      await page.goto("/?capture=1");
      await page.getByLabel("Text or URL").fill(sourceText);
      await page.getByRole("radio", { name: "Note", exact: true }).check();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByRole("link", { name: "Make task" })).toBeVisible();
      const listed = await request.get(
        `/api/library?q=${encodeURIComponent(sourceText)}`,
      );
      item = ((await listed.json()).items as Item[]).find(
        (candidate) => candidate.status === "active",
      );
      expect(item).toBeDefined();
      await page.getByRole("link", { name: "Make task" }).click();
      await page
        .getByRole("dialog", { name: "New task" })
        .getByRole("button", {
          name: "Cancel",
        })
        .click();
      await expect(
        page.getByRole("heading", { name: "Tasks", exact: true }),
      ).toBeFocused();
      await page.goBack();
      await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(
        page.getByRole("link", { name: "Open saved item" }),
      ).toHaveCount(0);
      const archived = await request.get(
        `/api/library?q=${encodeURIComponent(sourceText)}&status=archived`,
      );
      expect((await archived.json()).items).toMatchObject([
        { id: item!.id, status: "archived" },
      ]);
      const { quests } = (await (await request.get("/api/quests")).json()) as {
        quests: Quest[];
      };
      expect(quests.some((quest) => quest.sourceItemId === item!.id)).toBe(
        false,
      );
    } finally {
      if (item) await archiveItem(request, item);
    }
  });
});
