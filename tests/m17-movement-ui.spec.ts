import { expect, test } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

const source = {
  kind: "project_checkpoint",
  id: "11111111-1111-4111-8111-111111111111",
  title: "Garden checkpoint",
  href: "/quests/projects/11111111-1111-4111-8111-111111111111",
};

async function mockMovementApis(page: import("@playwright/test").Page) {
  await page.route("**/api/movement/sources**", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sources: [source],
        projects: [{ id: source.id, name: "Garden project" }],
      }),
    }),
  );
  await page.route("**/api/movement/requests**", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ requests: [] }),
    }),
  );
}

test.describe("M17 Movement responsive workspace", () => {
  test("keeps mode controls and evidence preview usable at phone width", async ({
    page,
  }) => {
    await mockMovementApis(page);
    await page.route("**/api/movement/guide/preflight", async (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preflight: {
            fingerprint: "a".repeat(64),
            requestId: "22222222-2222-4222-8222-222222222222",
            question: "Where did the garden plan stop?",
            destination: {
              id: "opencode",
              name: "OpenCode",
              available: false,
              reason: "OpenCode is disconnected.",
            },
            sources: [
              {
                ...source,
                version: 2,
                body: "Decision: map the beds.",
                checksum: "b".repeat(64),
              },
            ],
            unresolved: [],
            limits: { maxSources: 5, maxBytes: 32768, estimatedBytes: 25 },
          },
        }),
      }),
    );
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/movement");
    await expect(
      page.getByRole("button", { name: "Guide", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("button", { name: "Briefing", exact: true }),
    ).toBeVisible();
    await page.getByLabel("Question").fill("Where did the garden plan stop?");
    await page.getByRole("button", { name: "Review scope" }).click();
    await expect(
      page.getByRole("heading", { name: "Scope preview" }),
    ).toBeVisible();
    await expect(page.getByText("OpenCode is disconnected.")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Send to destination" }),
    ).toBeDisabled();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      )
      .toBe(true);
  });

  test("requires separate selection acceptance and one-time coordinator apply", async ({
    page,
  }) => {
    await mockMovementApis(page);
    const runId = "33333333-3333-4333-8333-333333333333";
    await page.route("**/api/movement/coordinator/preflight", async (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preflight: {
            fingerprint: "c".repeat(64),
            requestId: "44444444-4444-4444-8444-444444444444",
            question: "Plan the next step",
            destination: {
              id: "opencode",
              name: "OpenCode",
              model: "local",
              available: true,
            },
            sources: [
              {
                ...source,
                version: 2,
                body: "Decision: map the beds.",
                checksum: "d".repeat(64),
              },
            ],
            unresolved: [],
            limits: { maxSources: 5, maxBytes: 32768, estimatedBytes: 25 },
            target: { kind: "new_project" },
          },
        }),
      }),
    );
    await page.route("**/api/movement/coordinator", async (route) =>
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          run: { id: runId },
          request: { id: source.id },
          created: true,
        }),
      }),
    );
    const proposal = {
      goal: "Plan the next step",
      projectEdits: [
        {
          itemId: "55555555-5555-4555-8555-555555555555",
          targetId: null,
          expectedVersion: null,
          kind: "project",
          payload: { name: "Spring planting" },
        },
      ],
      questEdits: [],
      prerequisiteEdits: [],
      recommendations: { assignments: [], equipment: [] },
    };
    await page.route(`**/api/movement/coordinator/${runId}`, async (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          run: {
            id: runId,
            requestId: source.id,
            status: "completed",
            reviewState: "pending",
            version: 2,
          },
          request: {
            id: source.id,
            requestId: source.id,
            question: "Plan the next step",
            scope: {},
          },
          selection: {
            proposalVersion: 1,
            immutableArtifactChecksum: "e".repeat(64),
            selectionFingerprint: "f".repeat(64),
            sourceRefs: [],
          },
          artifact: {
            body: JSON.stringify(proposal),
            checksum: "e".repeat(64),
          },
        }),
      }),
    );
    await page.route(
      `**/api/movement/coordinator/${runId}/accept`,
      async (route) =>
        route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ created: true }),
        }),
    );
    await page.route(
      `**/api/movement/coordinator/${runId}/apply`,
      async (route) =>
        route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ created: true }),
        }),
    );
    await page.goto("/movement?mode=coordinator");
    await page.getByLabel("Goal").fill("Plan the next step");
    await page.getByRole("button", { name: "Review scope" }).click();
    await page.getByRole("button", { name: "Create proposal" }).click();
    await expect(
      page.getByRole("heading", { name: "Plan the next step" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Accept selected edits" }).click();
    await expect(
      page.getByText("Accepting the selection is separate", { exact: false }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Apply once" }).click();
    await expect(
      page.getByText("Selected coordinator changes applied once."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply once" })).toHaveCount(
      0,
    );
  });

  test("passes axe on the Movement shell", async ({ page }) => {
    await mockMovementApis(page);
    await page.goto("/movement");
    const scan = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(scan.violations.map(({ id }) => id)).toEqual([]);
  });
});
