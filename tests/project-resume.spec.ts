import { expect, test } from "@playwright/test";
import type { Project, ProjectView, Quest } from "../lib/workspace";

test("recovers an exact checkpoint and ranks actionable quests after a pause", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  test.skip(
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL!).hostname),
    "Use a disposable local database.",
  );
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Continuity ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as { project: Project };
  const endpoint = `/api/projects/${project.id}`;
  const path = `/quests/projects/${project.id}`;
  async function addQuest(
    title: string,
    status: Quest["status"],
    blockedReason?: string,
  ) {
    const response = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        title,
        projectId: project.id,
        blockedReason,
      },
    });
    expect(response.status()).toBe(201);
    const { quest } = (await response.json()) as { quest: Quest };
    if (status !== "ready") {
      expect(
        (
          await request.patch(`/api/quests/${quest.id}`, {
            data: { version: quest.version, status },
          })
        ).ok(),
      ).toBeTruthy();
    }
    return quest;
  }
  const returning = await browser.newContext({ baseURL });
  try {
    await page.goto(path);
    const resume = page.getByRole("region", { name: "Resume", exact: true });
    await expect(resume.getByText("No previous session yet")).toBeVisible();
    await addQuest("Earlier task in progress", "in_progress");
    const candidate = await addQuest("Current task in progress", "in_progress");
    await addQuest("Latest ready task", "ready");
    await addQuest(
      "Blocked in progress",
      "in_progress",
      "Waiting on a reference",
    );
    await addQuest("Needs review", "review");

    await page.reload();
    const opener = resume.getByRole("button", { name: "Save checkpoint" });
    await opener.focus();
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Project checkpoint" });
    const lastDecision = "  Keep the first draft.\nReview the reference.  ";
    const nextAction = "  Compare two source links.  ";
    await expect(dialog.getByLabel("Last decision")).toBeFocused();
    await dialog.getByLabel("Last decision").fill(lastDecision);
    await dialog.getByLabel("Next action").fill(nextAction);
    await dialog
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    await expect(resume.getByText("Saved a checkpoint.")).toBeVisible();
    await expect(
      resume.getByRole("button", { name: "Edit checkpoint" }),
    ).toBeFocused();
    const saved = (await (await request.get(endpoint)).json()) as ProjectView;
    expect(saved.project.checkpoint).toMatchObject({
      lastDecision,
      nextAction,
    });
    const paused = await request.patch(endpoint, {
      data: { version: saved.project.version, state: "paused" },
    });
    expect(paused.ok()).toBeTruthy();

    const other = await returning.newPage();
    await other.goto(path);
    await other.reload();
    const recap = other.getByRole("region", { name: "Resume", exact: true });
    expect(await recap.locator("dd").allTextContents()).toEqual([
      lastDecision,
      nextAction,
    ]);
    await expect(recap.locator("ol li")).toHaveCount(5);
    await expect(recap.locator("ol li").first()).toContainText("Paused");
    const next = recap.getByRole("link", {
      name: candidate.title,
      exact: true,
    });
    await expect(next).toHaveAttribute("href", `/quests/${candidate.id}`);
    await recap
      .getByRole("button", { name: "Resume project", exact: true })
      .click();
    await expect(recap.getByText("Resumed the project.")).toBeVisible();
    expect(
      ((await (await request.get(endpoint)).json()) as ProjectView).project
        .state,
    ).toBe("active");
    await next.click();
    await expect(other).toHaveURL(new RegExp(`/quests/${candidate.id}$`));
  } finally {
    await returning.close();
    const { project: current } = (await (
      await request.get(endpoint)
    ).json()) as ProjectView;
    if (current.state !== "archived") {
      await request.patch(endpoint, {
        data: { version: current.version, state: "archived" },
      });
    }
  }
});
