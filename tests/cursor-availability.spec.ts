import { isLocalTestTarget } from "./local-test-target";
import { expect, test, type APIRequestContext } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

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
  // The current status component renders a blocked Cursor runner outside the
  // select. Keep the fixture's reason aligned with that contract.
  const blockedReason = "Cursor unavailable � sandbox check failed.";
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
      ).toBeVisible();
      await expect(dialog.getByRole("option", { name: /Cursor/ })).toHaveCount(
        0,
      );
      await expect(dialog.getByText(/sandbox check failed/i)).toBeHidden();
      const diagnostics = dialog.getByText("Runner diagnostics", {
        exact: true,
      });
      await diagnostics.focus();
      await page.keyboard.press("Enter");
      await expect(dialog.getByText(/sandbox check failed/i)).toBeVisible();
      await page.keyboard.press("Enter");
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
      const recoveredOption = recovered.getByRole("option", {
        name: /Cursor.*grok-4\.7/,
      });
      await expect(recoveredOption).toBeEnabled();
      const scenario = recovered.getByRole("combobox", { name: "Scenario" });
      await scenario.selectOption("approval");
      await recovered
        .getByRole("combobox", { name: "Execution harness" })
        .selectOption("cursor");
      await expect(scenario).toHaveCount(0);
      await expect(
        recovered.getByText(/uses its hosted service through the PC runner/i),
      ).toBeVisible();
      await expect(
        recovered.getByRole("button", { name: "Review assignment" }),
      ).toBeVisible();
      await page.screenshot({
        path: `output/playwright/cursor-ui-test/${test.info().project.name}-cursor-available.png`,
        fullPage: true,
      });
      await recovered
        .getByRole("combobox", { name: "Execution harness" })
        .selectOption("mock");
      await expect(scenario).toHaveValue("draft");
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });
});
