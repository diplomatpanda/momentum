import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type LibraryItem = {
  id: string;
  title: string;
  version: number;
  status?: "active" | "archived";
};
type Project = {
  id: string;
  version: number;
  state?: string;
};

async function capture(request: APIRequestContext, title: string) {
  const response = await request.post("/api/library", {
    data: {
      text: `${title} ${crypto.randomUUID()}`,
      requestId: crypto.randomUUID(),
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as LibraryItem;
}

async function createActiveProject(
  request: APIRequestContext,
): Promise<Project> {
  const created = await request.post("/api/projects", {
    data: {
      name: `M19 Discover ${crypto.randomUUID()}`,
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()).project as Project;
  const active = await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "active" },
  });
  expect(active.status()).toBe(200);
  return (await active.json()).project as Project;
}

async function touchSource(request: APIRequestContext, item: LibraryItem) {
  const response = await request.patch(`/api/library/${item.id}`, {
    data: {
      version: item.version,
      title: item.title,
      context: null,
      tags: [],
    },
  });
  expect(response.status()).toBe(200);
  return (await response.json()).item as LibraryItem;
}

async function link(
  request: APIRequestContext,
  itemId: string,
  projectId: string,
) {
  const response = await request.post("/api/workspace-links", {
    data: { kind: "project", destinationId: projectId, itemId },
  });
  expect(response.status()).toBe(200);
}

async function archiveItem(request: APIRequestContext, item: LibraryItem) {
  const current = (await (await request.get(`/api/library/${item.id}`)).json())
    .item as LibraryItem;
  if (current?.status === "archived") return;
  await request.patch(`/api/library/${item.id}`, {
    data: { version: current.version, status: "archived" },
  });
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const current = (
    await (await request.get(`/api/projects/${project.id}`)).json()
  ).project as Project;
  if (!current || current.state === "archived") return;
  await request.patch(`/api/projects/${project.id}`, {
    data: { version: current.version, state: "archived" },
  });
}

async function expectConnectionSurface(
  page: Page,
  source: LibraryItem,
  projectId: string,
) {
  const card = page.getByRole("region", { name: "A saved source may help" });
  await expect(card).toBeVisible();
  await expect(
    page.locator(".connection-suggestion, .library-suggestion"),
  ).toHaveCount(1);
  await expect(card.locator(".connection-evidence a")).toHaveCount(2);
  await expect(
    card.getByRole("link", { name: "Open", exact: true }),
  ).toHaveAttribute("href", `/library/${source.id}`);
  const evidenceLinks = card.locator(".connection-evidence a");
  await expect(evidenceLinks.filter({ hasText: source.title })).toHaveAttribute(
    "href",
    `/library/${source.id}`,
  );
  await expect(
    evidenceLinks.filter({ hasText: "Project activity" }),
  ).toHaveAttribute("href", `/quests/projects/${projectId}#activity`);
  for (const name of ["Keep", "Snooze", "Dismiss"])
    await expect(card.getByRole("button", { name, exact: true })).toBeVisible();
  return card;
}

test.describe("M19-02 Hideout timely connection", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Requires a disposable local database.",
    );
    test.skip(
      !process.env.DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Writes require the browser to target the disposable test database.",
    );
  });

  test("keeps one evidence-linked slot quiet after keyboard or touch decisions", async ({
    page,
    request,
  }, testInfo) => {
    let first = await capture(request, "M19 linked source one");
    let second = await capture(request, "M19 linked source two");
    const firstProject = await createActiveProject(request);
    const secondProject = await createActiveProject(request);
    try {
      await link(request, first.id, firstProject.id);
      await link(request, second.id, secondProject.id);
      await page.addInitScript(() => {
        Object.defineProperty(globalThis.crypto, "randomUUID", {
          value: undefined,
          configurable: true,
        });
      });

      await page.goto("/");
      let card = page.getByRole("region", { name: "A saved source may help" });
      await expect(card).toBeVisible();
      const selectedHref = await card
        .locator('.connection-evidence a[href^="/library/"]')
        .getAttribute("href");
      const selected = [first, second].find(
        (item) => `/library/${item.id}` === selectedHref,
      );
      expect(selected).toBeTruthy();
      const other = selected?.id === first.id ? second : first;
      const selectedProject =
        selected?.id === first.id ? firstProject : secondProject;
      const otherProject =
        selected?.id === first.id ? secondProject : firstProject;
      card = await expectConnectionSurface(page, selected!, selectedProject.id);

      const useTouch = testInfo.project.name === "phone";
      const dismiss = card.getByRole("button", {
        name: "Dismiss",
        exact: true,
      });
      await dismiss.focus();
      await expect(dismiss).toBeFocused();
      if (useTouch) await dismiss.tap();
      else await page.keyboard.press("Enter");
      card = await expectConnectionSurface(page, other, otherProject.id);
      await expect(
        card.locator(`.connection-evidence a[href="/library/${selected!.id}"]`),
      ).toHaveCount(0);
      await expect(
        card.getByRole("button", { name: "Snooze", exact: true }),
      ).toBeEnabled();

      const dismissOther = card.getByRole("button", {
        name: "Dismiss",
        exact: true,
      });
      await dismissOther.focus();
      if (useTouch) await dismissOther.tap();
      else await page.keyboard.press("Enter");
      await expect(page.locator(".connection-suggestion")).toHaveCount(0);
      await page.reload();
      await expect(
        page.locator(".connection-suggestion, .library-suggestion"),
      ).toHaveCount(0);

      const current = (
        await (await request.get(`/api/library/${selected!.id}`)).json()
      ).item as LibraryItem;
      const revised = await touchSource(request, current);
      if (selected!.id === first.id) first = revised;
      else second = revised;
      await page.reload();
      card = await expectConnectionSurface(page, revised, selectedProject.id);
      const snooze = card.getByRole("button", { name: "Snooze", exact: true });
      await snooze.focus();
      await expect(snooze).toBeFocused();
      if (useTouch) await snooze.tap();
      else await page.keyboard.press("Enter");
      await expect(page.locator(".connection-suggestion")).toHaveCount(0);
      await page.reload();
      await expect(
        page.locator(".connection-suggestion, .library-suggestion"),
      ).toHaveCount(0);
    } finally {
      await archiveItem(request, first);
      await archiveItem(request, second);
      await archiveProject(request, firstProject);
      await archiveProject(request, secondProject);
    }
  });
});
