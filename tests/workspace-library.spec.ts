import { isLocalTestTarget } from "./local-test-target";
import { AxeBuilder } from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

type Project = { id: string; name: string; state: string; version: number };
type Quest = {
  id: string;
  title: string;
  projectId: string | null;
  version: number;
};
type Item = {
  id: string;
  title: string;
  body: string;
  originalUrl: string | null;
  status: "active" | "archived";
  version: number;
};

async function createProject(
  request: APIRequestContext,
  name = `M2 link project ${crypto.randomUUID()}`,
) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createItem(
  request: APIRequestContext,
  url = `https://example.test/momentum/${crypto.randomUUID()}`,
) {
  const response = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: url,
      context: "Canonical source for a M2 link test",
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as Item;
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const response = await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
  expect([200, 409]).toContain(response.status());
}

async function archiveItem(request: APIRequestContext, item: Item) {
  const current = (await (await request.get(`/api/library/${item.id}`)).json())
    .item as Item;
  if (current.status === "archived") return;
  const response = await request.patch(`/api/library/${item.id}`, {
    data: { version: current.version, status: "archived" },
  });
  expect(response.ok()).toBeTruthy();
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

function linkAction(page: Page) {
  return page.getByRole("button", {
    name: "Link saved item",
    exact: true,
  });
}

function makeQuestAction(page: Page) {
  return page.getByRole("button", { name: /Make quest/i });
}

test.describe("M2 Library links and quest conversion", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run Library-link mutation tests on a disposable local database.",
    );
  });

  test("links an active item from a project and removes only the link", async ({
    request,
    page,
  }) => {
    const project = await createProject(request);
    const item = await createItem(request);
    try {
      await page.goto(`/quests/projects/${project.id}`);
      await expect(linkAction(page)).toBeVisible();
      await linkAction(page).click();
      const picker = page.getByRole("dialog");
      await picker
        .getByRole("searchbox", { name: "Search saved items" })
        .fill(item.title);
      await picker.getByRole("radio", { name: item.title + " Link" }).check();
      await picker
        .getByRole("button", { name: "Link item", exact: true })
        .click();
      const libraryRegion = page.getByRole("region", {
        name: "Library",
        exact: true,
      });
      await expect(
        libraryRegion.locator(`a[href="/library/${item.id}"]`),
      ).toBeVisible();

      await page.goto(`/library/${item.id}`);
      const usedIn = page.getByRole("region", {
        name: "Used in",
        exact: true,
      });
      await expect(usedIn).toBeVisible();
      await expect(
        usedIn.getByRole("link", { name: project.name, exact: true }),
      ).toBeVisible();

      await page.goto(`/quests/projects/${project.id}`);
      const workspaceLibrary = page.getByRole("region", {
        name: "Library",
        exact: true,
      });
      const remove = workspaceLibrary
        .getByRole("button", { name: /Remove|Unlink/i })
        .first();
      await expect(remove).toBeVisible();
      await remove.click();
      await expect(
        workspaceLibrary.locator(`a[href="/library/${item.id}"]`),
      ).toHaveCount(0);
      await expect((await request.get(`/api/library/${item.id}`)).ok()).toBe(
        true,
      );
      await expect(
        (await request.get(`/api/projects/${project.id}`)).ok(),
      ).toBe(true);
    } finally {
      await archiveProject(request, project);
      await archiveItem(request, item);
    }
  });

  test("makes one canonical quest, keeps its source URL, and reuses it after archive and move", async ({
    request,
    page,
  }) => {
    const sourceProject = await createProject(
      request,
      `Source project ${crypto.randomUUID()}`,
    );
    const destination = await createProject(
      request,
      `Destination project ${crypto.randomUUID()}`,
    );
    const item = await createItem(request);
    let quest: Quest | undefined;
    try {
      await page.goto(`/library/${item.id}`);
      await expect(makeQuestAction(page)).toBeVisible();
      const opener = makeQuestAction(page);
      await opener.click();
      const dialog = page.getByRole("dialog");
      const title = dialog.getByLabel("Title", { exact: true });
      await expect(title).toHaveValue(item.title);
      await dialog
        .getByRole("combobox", { name: "Project", exact: true })
        .selectOption(sourceProject.id);
      await dialog
        .getByRole("button", { name: /Create quest|Make quest/i })
        .click();
      await expect(page).toHaveURL(/\/quests\//);
      const questId = new URL(page.url()).pathname.split("/").pop();
      quest = (await (await request.get(`/api/quests/${questId}`)).json())
        .quest as Quest;
      const workspaceLibrary = page.getByRole("region", {
        name: "Library",
        exact: true,
      });
      await expect(
        workspaceLibrary.locator(`a[href="/library/${item.id}"]`),
      ).toBeVisible();
      const source = workspaceLibrary.getByRole("link", {
        name: item.title,
        exact: true,
      });
      await source.click();
      await expect(page).toHaveURL(new RegExp(`/library/${item.id}$`));
      await expect(page.locator(".capture-raw")).toHaveText(item.body);
      await expect(
        page.getByRole("link", { name: "Open original URL" }),
      ).toHaveAttribute("href", item.originalUrl!);
      await expect(page.locator(`a[href="/quests/${quest.id}"]`)).toHaveCount(
        1,
      );
      await expect(makeQuestAction(page)).toHaveCount(0);

      const moved = await request.patch(`/api/quests/${quest.id}`, {
        data: { version: quest.version, projectId: destination.id },
      });
      expect(moved.ok()).toBeTruthy();
      quest = (await moved.json()).quest as Quest;
      await archiveItem(request, item);
      await page.goto(`/library/${item.id}`);
      await expect(
        page.getByRole("button", { name: "Restore", exact: true }),
      ).toBeVisible();
      const usedIn = page.getByRole("region", {
        name: "Used in",
        exact: true,
      });
      const existingQuest = usedIn.locator(`a[href="/quests/${quest.id}"]`);
      await expect(existingQuest).toHaveCount(1);
      await expect(page.locator(".capture-raw")).toHaveText(item.body);
      const repeat = await request.post(`/api/library/${item.id}/quest`, {
        data: { title: "A retried conversion", projectId: sourceProject.id },
      });
      expect(repeat.status()).toBe(200);
      expect((await repeat.json()).quest).toMatchObject({
        id: quest.id,
        projectId: destination.id,
      });
      await existingQuest.click();
      await expect(
        page
          .locator(".workspace-project-meta")
          .getByRole("link", { name: destination.name, exact: true }),
      ).toBeVisible();
    } finally {
      await archiveProject(request, sourceProject);
      await archiveProject(request, destination);
      await archiveItem(request, item);
    }
  });

  test("keeps link and conversion controls keyboard accessible on mobile", async ({
    request,
    page,
  }) => {
    const project = await createProject(request);
    const item = await createItem(request);
    try {
      for (const width of [320, 393]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`/library/${item.id}`);
        await expectNoOverflow(page);
        const action = makeQuestAction(page);
        await action.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.getByLabel("Title", { exact: true })).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(action).toBeFocused();
      }
      await page.setViewportSize({ width: 393, height: 844 });
      await page.goto(`/quests/projects/${project.id}`);
      await expectNoOverflow(page);
      const scan = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(scan.violations.map(({ id }) => id)).toEqual([]);
    } finally {
      await archiveProject(request, project);
      await archiveItem(request, item);
    }
  });
});
