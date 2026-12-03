import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Project, Quest } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

test("project pages omit retired Resume and Milestones cards", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const created = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Welcome fixture ${crypto.randomUUID()}`,
    },
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: Project };
  const endpoint = `/api/projects/${project.id}`;
  const path = `/quests/projects/${project.id}`;
  let source: { id: string; title: string; version: number } | undefined;
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(path);
    await expect(
      page.getByRole("region", { name: "Resume", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Milestones", exact: true }),
    ).toHaveCount(0);

    const saved = await request.patch(endpoint, {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Keep the recorded measurements.",
          nextAction: "Compare the samples.",
        },
      },
    });
    expect(saved.ok()).toBeTruthy();
    expect((await saved.json()).project).toMatchObject({
      checkpoint: {
        lastDecision: "Keep the recorded measurements.",
        nextAction: "Compare the samples.",
      },
    });
    const addedQuest = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        title: "Read the first sample",
        projectId: project.id,
      },
    });
    expect(addedQuest.status()).toBe(201);
    const { quest } = (await addedQuest.json()) as { quest: Quest };
    const captured = await request.post("/api/library", {
      data: { requestId: crypto.randomUUID(), text: "Recorded samples" },
    });
    expect(captured.status()).toBe(201);
    const capturedSource = (await captured.json()).item as NonNullable<
      typeof source
    >;
    source = capturedSource;
    const linked = await request.post("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: source.id },
    });
    expect(linked.ok()).toBeTruthy();

    await page.reload();
    await expect(
      page.getByRole("region", { name: "Resume", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Milestones", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: quest.title, exact: true }),
    ).toHaveAttribute("href", `/tasks/${quest.id}`);
    const sourceLink = page.getByRole("link", {
      name: source.title,
      exact: true,
    });
    await expect(sourceLink).toHaveAttribute("href", `/library/${source.id}`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    const accessibility = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(accessibility.violations.map(({ id }) => id)).toEqual([]);

    const archived = await request.patch(`/api/library/${source.id}`, {
      data: { version: source.version, status: "archived" },
    });
    expect(archived.ok()).toBeTruthy();
    source = undefined;
    await page.reload();
    await expect(sourceLink).toBeVisible();
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  } finally {
    if (source) {
      await request.patch(`/api/library/${source.id}`, {
        data: { version: source.version, status: "archived" },
      });
    }
    const current = (await (await request.get(endpoint)).json())
      .project as Project;
    await request.patch(endpoint, {
      data: { state: "archived", version: current.version },
    });
  }
});
