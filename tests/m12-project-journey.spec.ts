import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Project, Quest } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

test("opens the factual project overview at phone and desktop widths", async ({
  baseURL,
  page,
  request,
}, testInfo) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  test.skip(
    testInfo.project.name !== "desktop",
    "This journey sets both widths in one workspace.",
  );
  const goal =
    "Compare the two recorded samples before approving the next draft.";
  const createProject = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Return to ${crypto.randomUUID().slice(0, 8)}`,
    },
  });
  expect(createProject.status()).toBe(201);
  const { project } = (await createProject.json()) as { project: Project };
  const createChild = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Child of ${project.name}`,
      parentProjectId: project.id,
    },
  });
  expect(createChild.status()).toBe(201);
  const { project: childProject } = (await createChild.json()) as {
    project: Project;
  };
  const endpoint = `/api/projects/${project.id}`;
  const path = `/quests/projects/${project.id}`;
  try {
    await page.setViewportSize({ width: 393, height: 844 });
    await page.goto("/quests?view=projects");
    const projectSearch = page.getByRole("searchbox", {
      name: "Search projects",
    });
    const projectToggle = page.getByRole("button", {
      name: new RegExp(`^(Expand|Collapse) ${project.name}$`),
    });
    const view = page.getByRole("group", { name: "Project view" });
    const board = view.getByRole("button", { name: "Board" });
    const list = view.getByRole("button", { name: "List" });
    await expect(list).toHaveAttribute("aria-pressed", "true");
    await expect(projectToggle).toHaveAttribute("aria-expanded", "false");
    await projectToggle.press("Enter");
    await expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    await expect(projectToggle).toBeFocused();
    await projectToggle.press("Enter");
    await projectSearch.fill(childProject.name);
    await expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.getByRole("link", { name: childProject.name, exact: true }),
    ).toBeVisible();
    await board.press("Enter");
    await expect(board).toHaveText("");
    await expect(board).toHaveAttribute("aria-pressed", "true");
    await expect(projectSearch).toHaveValue(childProject.name);
    const projectCard = page
      .getByRole("region", { name: "Idea", exact: true })
      .getByRole("link", { name: new RegExp(childProject.name) });
    await expect(projectCard).toHaveClass("workspace-quest-card");
    await expect(projectCard).toHaveAttribute(
      "href",
      `/quests/projects/${childProject.id}`,
    );
    await expect(
      (
        await new AxeBuilder({ page })
          .include(".workspace-board")
          .withTags(["wcag2a", "wcag2aa"])
          .analyze()
      ).violations,
    ).toEqual([]);
    await list.press("Enter");
    await expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    await projectSearch.fill("");
    const projectLink = page
      .getByRole("region", { name: "Active projects", exact: true })
      .getByRole("link", { name: project.name, exact: true });
    await expect(projectLink.locator("..")).toHaveClass(/task-tree-row/);
    await projectLink.focus();
    await projectLink.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByText("No goal recorded.")).toBeVisible();
    await expect(page.getByText("No previous session yet")).toBeVisible();
    await expect(
      page.getByText("No actionable quest right now."),
    ).toBeVisible();

    const edited = await request.patch(endpoint, {
      data: { version: project.version, description: goal, state: "active" },
    });
    expect(edited.ok()).toBeTruthy();
    const { project: activeProject } = (await edited.json()) as {
      project: Project;
    };
    const saved = await request.patch(endpoint, {
      data: {
        version: activeProject.version,
        checkpoint: {
          lastDecision: "Use two samples",
          nextAction: "Check the first draft",
        },
      },
    });
    expect(saved.ok()).toBeTruthy();
    const questResponse = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        projectId: project.id,
        title: "Read the first sample",
      },
    });
    expect(questResponse.status()).toBe(201);
    const { quest } = (await questResponse.json()) as { quest: Quest };
    expect(
      (
        await request.patch(`/api/quests/${quest.id}`, {
          data: { version: quest.version, status: "in_progress" },
        })
      ).ok(),
    ).toBeTruthy();

    for (const width of [393, 1366]) {
      await page.setViewportSize({ width, height: width === 393 ? 844 : 900 });
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("region", { name: "Goal" })).toContainText(
        goal,
      );
      const resume = page.getByRole("region", { name: "Resume" });
      await expect(resume.getByText("Use two samples")).toBeVisible();
      await expect(
        resume.getByRole("link", { name: quest.title }),
      ).toHaveAttribute("href", `/tasks/${quest.id}`);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(width);
      const accessibility = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(accessibility.violations.map(({ id }) => id)).toEqual([]);
      if (process.env.MOMENTUM_SCREENSHOTS === "1") {
        await page.screenshot({
          path: testInfo.outputPath(`m12-overview-${width}.png`),
          fullPage: true,
        });
      }

      await page.goto("/quests?view=projects");
      await projectLink.focus();
      await projectLink.press("Enter");
      await expect(resume.getByText("Check the first draft")).toBeVisible();
    }
  } finally {
    const current = (await (await request.get(endpoint)).json())
      .project as Project;
    await request.patch(endpoint, {
      data: { state: "archived", version: current.version },
    });
    await request.patch(`/api/projects/${childProject.id}`, {
      data: {
        state: "archived",
        version: (
          (await (await request.get(`/api/projects/${childProject.id}`)).json())
            .project as Project
        ).version,
      },
    });
  }
});

test("collapses project areas without hiding the area link", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const areaResponse = await request.post("/api/areas", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Area ${crypto.randomUUID().slice(0, 8)}`,
    },
  });
  expect(areaResponse.status()).toBe(201);
  const { area } = (await areaResponse.json()) as {
    area: { id: string; name: string; version: number };
  };
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Area project ${crypto.randomUUID().slice(0, 8)}`,
      areaId: area.id,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as {
    project: Project;
  };
  try {
    await page.goto("/quests?view=projects");
    const areaLink = page.getByRole("link", { name: area.name, exact: true });
    const projectLink = page.getByRole("link", {
      name: project.name,
      exact: true,
    });
    await expect(areaLink).toBeVisible();
    await expect(projectLink).toBeVisible();
    const areaToggle = areaLink.locator("..").getByRole("button");
    await expect(areaToggle).toHaveAttribute("aria-expanded", "true");
    await areaToggle.click();
    await expect(areaToggle).toHaveAttribute("aria-expanded", "false");
    await expect(projectLink).toBeHidden();
    const search = page.getByRole("searchbox", { name: "Search projects" });
    await search.fill(project.name);
    await expect(areaToggle).toHaveAttribute("aria-expanded", "true");
    await expect(projectLink).toBeVisible();
    await search.clear();
    await expect(areaToggle).toHaveAttribute("aria-expanded", "false");
    await expect(projectLink).toBeHidden();
    await areaToggle.click();
    await expect(projectLink).toBeVisible();
  } finally {
    const current = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project as Project;
    await request.patch(`/api/projects/${project.id}`, {
      data: { state: "archived", version: current.version },
    });
    await request.patch(`/api/areas/${area.id}`, {
      data: { archived: true, version: area.version },
    });
  }
});
