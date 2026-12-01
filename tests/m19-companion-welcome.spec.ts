import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Project, Quest } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

test("recaps recorded work and remembers muted companion language", async ({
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
    const resume = page.getByRole("region", { name: "Resume", exact: true });
    const greeting = resume.getByText("Welcome back.", { exact: false });
    const mute = resume.getByRole("button", {
      name: "Mute companion greeting",
      exact: true,
    });
    const unmute = resume.getByRole("button", {
      name: "Unmute companion greeting",
      exact: true,
    });
    await expect(resume.getByText("No previous session yet")).toBeVisible();
    await expect(greeting).toHaveCount(0);
    await expect(mute).toHaveCount(0);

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
    await expect(greeting).toBeVisible();
    await expect(
      resume.getByText("Compare the samples.", { exact: true }),
    ).toBeVisible();
    await expect(resume.getByText("Saved a checkpoint.")).toBeVisible();
    await expect(
      resume.getByRole("link", { name: quest.title }),
    ).toHaveAttribute("href", `/tasks/${quest.id}`);
    const sourceLink = resume.getByRole("link", { name: source.title });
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

    await mute.focus();
    await mute.press("Space");
    await expect(unmute).toBeFocused();
    await expect(greeting).toHaveCount(0);
    await page.reload();
    await expect(unmute).toBeVisible();
    await expect(greeting).toHaveCount(0);
    await expect(
      resume.getByText("Keep the recorded measurements.", { exact: true }),
    ).toBeVisible();
    const archived = await request.patch(`/api/library/${source.id}`, {
      data: { version: source.version, status: "archived" },
    });
    expect(archived.ok()).toBeTruthy();
    source = undefined;
    await page.reload();
    await expect(sourceLink).toHaveCount(0);
    await unmute.click();
    await expect(greeting).toBeVisible();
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
