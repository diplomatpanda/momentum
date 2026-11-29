import { isLocalTestTarget } from "./local-test-target";
import { expect, test, type APIRequestContext } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { OPENCODE_GO_HARNESS } from "../lib/harness";

type Project = { id: string; version: number };
type Quest = { id: string; version: number; title: string };

async function createFixture(request: APIRequestContext) {
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Cursor UI ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as Project;
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `Cursor availability ${crypto.randomUUID()}`,
      notes: "A browser-only availability fixture.",
      projectId: project.id,
    },
  });
  expect(questResponse.status()).toBe(201);
  return { project, quest: (await questResponse.json()).quest as Quest };
}

async function archiveFixture(request: APIRequestContext, project: Project) {
  const response = await request.get(`/api/projects/${project.id}`);
  if (!response.ok()) return;
  const view = (await response.json()) as { project: Project; quests: Quest[] };
  if (view.project) {
    await request.patch(`/api/projects/${project.id}`, {
      data: { version: view.project.version, state: "archived" },
    });
  }
}

function assignmentOptions(quest: Quest, cursorAvailable: boolean) {
  const blockedReason = "Cursor unavailable. Sandbox check failed.";
  const cursor = {
    id: "cursor",
    name: "Cursor",
    simulated: false,
    capabilities: ["read_library", "write_draft"],
    features: {
      continuation: false,
      toolApprovals: false,
      simulatedApproval: false,
    },
    available: cursorAvailable,
    model: "grok-4.7",
    version: "2026.11.19-f005e9d",
    ...(cursorAvailable ? {} : { reason: blockedReason }),
  };
  return {
    options: {
      quest: {
        id: quest.id,
        title: quest.title,
        version: quest.version,
        notes: "A browser-only availability fixture.",
      },
      agents: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Scout",
          version: 1,
          capabilityIds: ["write_draft"],
          defaultHarnessId: "cursor",
        },
        {
          id: "00000000-0000-4000-8000-000000000002",
          name: "Patch",
          version: 1,
          capabilityIds: ["write_draft"],
          defaultHarnessId: "mock",
        },
        {
          id: "00000000-0000-4000-8000-000000000003",
          name: "Scribe",
          version: 1,
          capabilityIds: ["read_library"],
          defaultHarnessId: OPENCODE_GO_HARNESS.id,
        },
      ],
      items: [],
      harnesses: [
        {
          id: "mock",
          name: "Local simulation",
          simulated: true,
          capabilities: ["read_library", "write_draft"],
          features: {
            continuation: false,
            toolApprovals: false,
            simulatedApproval: true,
          },
          available: true,
        },
        cursor,
        { ...OPENCODE_GO_HARNESS, available: true },
      ],
      workerAvailable: true,
    },
  };
}

test.describe("Cursor runner availability", () => {
  test("keeps a sandbox-blocked Cursor unavailable and reflects recovery", async ({
    page,
    request,
    baseURL,
  }) => {
    test.skip(
      process.env.MOMENTUM_WORKER_TEST !== "1" || !isLocalTestTarget(baseURL),
      "Run against the disposable local worker stack.",
    );
    const fixture = await createFixture(request);
    let optionsRequests = 0;
    await page.route(
      `**/api/quests/${fixture.quest.id}/runs`,
      async (route) => {
        if (route.request().method() === "GET") {
          optionsRequests += 1;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(
              assignmentOptions(fixture.quest, optionsRequests > 1),
            ),
          });
          return;
        }
        await route.continue();
      },
    );
    try {
      await page.goto(`/quests/${fixture.quest.id}`);
      await page
        .getByRole("button", { name: /Assign (simulation|quest)/ })
        .click();
      const dialog = page.getByRole("dialog");
      await expect(
        dialog.getByRole("combobox", { name: "Execution harness" }),
      ).toHaveCount(0);
      await expect(dialog.getByRole("option", { name: /Cursor/ })).toHaveCount(
        0,
      );
      const goal = dialog.getByLabel("Goal");
      const companion = dialog.getByRole("combobox", { name: "Companion" });
      const start = dialog.getByRole("button", { name: "Start", exact: true });
      await expect(companion).toHaveValue("auto");
      await expect(start).toBeEnabled();
      await expect(
        dialog.getByText("Auto will use a simulated local run."),
      ).toBeVisible();
      await expect(goal).toHaveValue(fixture.quest.title);
      await goal.fill("Summarize the fixture.");
      await companion.selectOption("00000000-0000-4000-8000-000000000002");
      await expect(start).toBeEnabled();
      await expect(dialog.getByText("Simulated demo")).toBeVisible();
      await expect(goal).toHaveValue("Summarize the fixture.");
      await companion.selectOption("00000000-0000-4000-8000-000000000001");
      await expect(start).toBeDisabled();
      await expect(dialog.getByText(/sandbox check failed/i)).toBeVisible();
      expect(
        (
          await new AxeBuilder({ page })
            .include('dialog[open], [role="dialog"]')
            .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
            .analyze()
        ).violations,
      ).toEqual([]);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: `output/playwright/cursor-ui-test/${test.info().project.name}-cursor-blocked.png`,
        fullPage: true,
      });

      await dialog.getByRole("button", { name: "Close dialog" }).click();
      await page
        .getByRole("button", { name: /Assign (simulation|quest)/ })
        .click();
      const recovered = page.getByRole("dialog");
      await expect.poll(() => optionsRequests).toBe(2);
      await expect(
        recovered.getByRole("combobox", { name: "Execution harness" }),
      ).toHaveCount(0);
      await expect(
        recovered.getByText(/uses its hosted service through the PC runner/i),
      ).toHaveCount(0);
      await expect(start).toBeEnabled();
      await expect(companion).toHaveValue("auto");
      await expect(recovered.getByText("Simulated demo")).toHaveCount(0);
      await companion.selectOption({ label: "Scribe · v1" });
      await expect(start).toBeDisabled();
      await expect(
        recovered.getByText("OpenCode Go", { exact: true }),
      ).toHaveCount(0);
      await expect(
        recovered.getByText(/OpenCode Go receives the companion instructions/i),
      ).toHaveCount(0);
      await expect(
        recovered.getByText(/Draft writing is not an available capability/i),
      ).toHaveCount(0);
      await companion.selectOption({ label: "Scout · v1" });
      await expect(start).toBeEnabled();
      await page.screenshot({
        path: `output/playwright/cursor-ui-test/${test.info().project.name}-cursor-available.png`,
        fullPage: true,
      });
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });
});
