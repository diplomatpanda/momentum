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
    await page.goto("/tasks");
    await page.getByRole("button", { name: "Hide empty parents" }).click();
    const branch = page.locator(
      `.task-tree-project:has(> .task-tree-row > [data-tree-toggle="${project.id}"])`,
    );
    const projectToggle = branch.getByRole("button", {
      name: `${project.name} 0 tasks`,
      exact: true,
    });
    const projectLink = branch.getByRole("link", {
      name: `Open project ${project.name}`,
      exact: true,
    });
    await expect(projectToggle).toHaveAttribute("aria-expanded", "false");
    await projectToggle.press("Enter");
    await expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    await expect(projectToggle).toBeFocused();
    await expect(
      branch.getByRole("button", {
        name: `Add task to ${childProject.name}`,
        exact: true,
      }),
    ).toBeVisible();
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

      await page.goto("/tasks");
      await branch.locator(`[data-tree-toggle="${project.id}"]`).press("Enter");
      await projectLink.focus();
      await projectLink.press("Enter");
      await expect(
        resume.getByText("Check the first draft", { exact: true }),
      ).toBeVisible();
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
    await page.goto("/tasks");
    await page.getByRole("button", { name: "Hide empty parents" }).click();
    const areaLink = page.getByRole("link", {
      name: `Open area ${area.name}`,
      exact: true,
    });
    const projectAction = page.getByRole("button", {
      name: `Add task to ${project.name}`,
      exact: true,
    });
    const areaToggle = page.getByRole("button", {
      name: `${area.name} 0 tasks`,
      exact: true,
    });
    await expect(areaLink).toHaveAttribute("href", `/quests/areas/${area.id}`);
    await expect(projectAction).toBeVisible();
    await expect(areaToggle).toHaveAttribute("aria-expanded", "true");
    await areaToggle.click();
    await expect(areaToggle).toHaveAttribute("aria-expanded", "false");
    await expect(projectAction).toBeHidden();
    await expect(areaLink).toBeVisible();
    await areaToggle.press("Enter");
    await expect(projectAction).toBeVisible();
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
