import { expect, test } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { mkdir } from "node:fs/promises";

const source = {
  kind: "project_checkpoint",
  id: "11111111-1111-4111-8111-111111111111",
  title: "Garden checkpoint",
  href: "/quests/projects/11111111-1111-4111-8111-111111111111",
};

async function mockMovementApis(
  page: import("@playwright/test").Page,
  onHistoryRequest?: (url: string) => void,
  historyRows: Record<string, unknown>[] = [],
  sourceResponse: Record<string, unknown> = {
    sources: [source],
    projects: [{ id: source.id, name: "Garden project" }],
  },
) {
  await page.route("**/api/movement/sources**", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(sourceResponse),
    }),
  );
  await page.route("**/api/movement/requests**", async (route) => {
    onHistoryRequest?.(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ requests: historyRows }),
    });
  });
}

test.describe("M17 Movement responsive workspace", () => {
  test("selects the actual changed sources from the last accepted briefing", async ({
    page,
  }) => {
    const changed = {
      kind: "library",
      id: "22222222-2222-4222-8222-222222222222",
      title: "Changed note",
      href: "/library/22222222-2222-4222-8222-222222222222",
    };
    const unchanged = {
      kind: "library",
      id: "33333333-3333-4333-8333-333333333333",
      title: "Unchanged note",
      href: "/library/33333333-3333-4333-8333-333333333333",
    };
    await mockMovementApis(page, undefined, [], {
      sources: [changed, unchanged],
      projects: [],
      briefingScope: {
        available: true,
        lastBriefingAt: "2026-11-29T12:00:00.000Z",
        changedSourceKeys: [`library:${changed.id}`],
      },
    });
    await page.goto("/movement");
    await page.getByRole("button", { name: "Briefing", exact: true }).click();
    await expect(
      page.getByLabel("What changed since my last briefing?"),
    ).toBeEnabled();
    await page.getByLabel("What changed since my last briefing?").check();
    await expect(page.getByLabel("Briefing question (optional)")).toHaveValue(
      "What changed since my last briefing?",
    );
    await expect(
      page.getByRole("checkbox", { name: "Changed note", exact: true }),
    ).toBeChecked();
    await expect(
      page.getByRole("checkbox", { name: "Unchanged note", exact: true }),
    ).not.toBeChecked();
    await expect(
      page.getByText("1 changed source", { exact: false }),
    ).toBeVisible();
  });

  test("uses server-seeded history on first load and refreshes after a mode switch", async ({
    page,
  }) => {
    const historyRequests: string[] = [];
    await mockMovementApis(page, (url) => historyRequests.push(url));
    await page.goto("/movement");
    await expect.poll(() => historyRequests.length).toBe(0);

    await page.getByRole("button", { name: "Briefing", exact: true }).click();
    await expect.poll(() => historyRequests.length).toBe(1);
    expect(historyRequests[0]).toContain(
      "/api/movement/requests?mode=briefing",
    );
  });

  test("keeps legacy requests while filtering history to the selected mode", async ({
    page,
  }) => {
    await mockMovementApis(page, undefined, [
      {
        id: "legacy-request",
        requestId: "legacy-request",
        question: "Legacy request",
        createdAt: "2026-11-26T12:00:00.000Z",
        runId: null,
        status: "Saved",
        reviewState: null,
      },
      {
        id: "guide-request",
        requestId: "guide-request",
        question: "Guide request",
        createdAt: "2026-11-26T11:00:00.000Z",
        runId: null,
        status: "Saved",
        reviewState: null,
        mode: "guide",
      },
      {
        id: "briefing-request",
        requestId: "briefing-request",
        question: "Briefing request",
        createdAt: "2026-11-26T10:00:00.000Z",
        runId: null,
        status: "Saved",
        reviewState: null,
        mode: "briefing",
      },
    ]);
    await page.goto("/movement");
    await page.getByRole("button", { name: "Briefing", exact: true }).click();
    await expect(
      page.getByRole("link", { name: "Legacy request", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Briefing request", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Guide request", exact: true }),
    ).toHaveCount(0);
  });

  test("keeps mode controls and evidence preview usable at phone width", async ({
    page,
  }) => {
    await mockMovementApis(page);
    let disconnectedCalls = 0;
    await page.route("**/api/movement/guide/preflight", async (route) => {
      disconnectedCalls += 1;
      await route.fulfill({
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
      });
    });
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
    expect(disconnectedCalls).toBe(1);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      )
      .toBe(true);
  });

  test("uses legacy Guide only when the server explicitly offers it", async ({
    page,
  }) => {
    await mockMovementApis(page);
    const requestBodies: Record<string, unknown>[] = [];
    await page.route("**/api/movement/guide/preflight", async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      requestBodies.push(body);
      if (requestBodies.length === 1) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            preflight: {
              fingerprint: "1".repeat(64),
              requestId: body.requestId,
              question: "Legacy guide",
              destination: {
                id: "opencode",
                name: "OpenCode",
                available: false,
                reason: "Live Guide is disabled.",
                legacyGuideAvailable: true,
              },
              sources: [],
              unresolved: [],
              limits: { maxSources: 5, maxBytes: 32768, estimatedBytes: 0 },
            },
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preflight: {
            fingerprint: "2".repeat(64),
            requestId: body.requestId,
            question: "Legacy guide",
            destination: { name: "Local guide", available: true },
            sources: [],
            unresolved: [],
            limits: { maxSources: 5, maxBytes: 32768, estimatedBytes: 0 },
          },
        }),
      });
    });
    await page.goto("/movement");
    await page.getByLabel("Question").fill("Legacy guide");
    await page.getByRole("button", { name: "Review scope" }).click();
    await expect(
      page.getByRole("heading", { name: "Scope preview" }),
    ).toBeVisible();
    await expect.poll(() => requestBodies.length).toBe(2);
    expect(requestBodies[0].destination).toBe("opencode");
    expect(requestBodies[1].destination).toBeUndefined();
    expect(requestBodies[0].requestId).toBe(requestBodies[1].requestId);
  });

  test("keeps each mode draft and reports selected evidence count", async ({
    page,
  }) => {
    await mockMovementApis(page);
    await page.goto("/movement");
    await page.getByLabel("Question").fill("Keep this Guide draft");
    await page.getByLabel("Garden checkpoint").check();
    await expect(
      page.getByText("Available bounded context · 1 selected"),
    ).toBeVisible();

    await page.getByRole("button", { name: "Briefing", exact: true }).click();
    await page
      .getByLabel("Briefing question (optional)")
      .fill("Keep this Briefing draft");
    await page.getByRole("button", { name: "Guide", exact: true }).click();

    await expect(page.getByLabel("Question")).toHaveValue(
      "Keep this Guide draft",
    );
    await expect(page.getByLabel("Garden checkpoint")).toBeChecked();
  });

  test("rotates request IDs for new preflight sends", async ({ page }) => {
    await mockMovementApis(page);
    const ids: string[] = [];
    await page.route("**/api/movement/guide/preflight", async (route) => {
      const body = route.request().postDataJSON() as { requestId: string };
      ids.push(body.requestId);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preflight: {
            fingerprint: "3".repeat(64),
            requestId: body.requestId,
            question: "A new send",
            destination: { id: "opencode", name: "OpenCode", available: true },
            sources: [],
            unresolved: [],
            limits: { maxSources: 5, maxBytes: 32768, estimatedBytes: 0 },
          },
        }),
      });
    });
    await page.goto("/movement");
    await page.getByLabel("Question").fill("A new send");
    await page.getByRole("button", { name: "Review scope" }).click();
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("button", { name: "Review scope" }).click();
    await expect.poll(() => ids.length).toBe(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  test("requires separate selection acceptance and one-time coordinator apply", async ({
    page,
  }, testInfo) => {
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
    let runDetailCalls = 0;
    await page.route(`**/api/runs/${runId}`, async (route) => {
      runDetailCalls += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          run: {
            id: runId,
            status: runDetailCalls === 1 ? "queued" : "completed",
            reviewState: "pending",
            version: 2,
            error: null,
          },
        }),
      });
    });
    const proposal = {
      contractVersion: 1,
      kind: "assistant_coordinator_proposal",
      goal: "Plan the next step",
      sourceRefs: [],
      projectEdits: [
        {
          itemId: "55555555-5555-4555-8555-555555555555",
          targetId: null,
          expectedVersion: null,
          kind: "project",
          payload: { name: "Spring planting" },
        },
      ],
      questEdits: [
        {
          itemId: "77777777-7777-4777-8777-777777777777",
          targetId: "88888888-8888-4888-8888-888888888888",
          expectedVersion: 2,
          kind: "quest",
          payload: { title: "Updated beds", projectId: source.id },
        },
      ],
      prerequisiteEdits: [
        {
          itemId: "99999999-9999-4999-8999-999999999999",
          targetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          expectedVersion: 1,
          kind: "prerequisite",
          payload: {
            action: "add",
            projectId: source.id,
            questId: "88888888-8888-4888-8888-888888888888",
            prerequisiteQuestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          },
        },
      ],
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
            scope: { movement: { target: { kind: "new_project" } } },
          },
          selection: {
            proposalVersion: 1,
            immutableArtifactChecksum: "e".repeat(64),
            selectionFingerprint: "f".repeat(64),
            sourceRefs: [],
          },
          proposal: {
            proposal,
            proposalVersion: 1,
            selectionFingerprint: "f".repeat(64),
          },
          artifact: {
            body: JSON.stringify(proposal),
            checksum: "e".repeat(64),
          },
          targetLabels: {
            [source.id]: "Garden project",
            "88888888-8888-4888-8888-888888888888": "Old beds",
            "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": "Prepare beds",
          },
        }),
      }),
    );
    await page.route(
      `**/api/movement/coordinator/${runId}/accept`,
      async (route) => {
        const body = route.request().postDataJSON() as { requestId: string };
        expect(body.requestId).not.toBe(source.id);
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ created: true }),
        });
      },
    );
    await page.route(
      `**/api/movement/coordinator/${runId}/preview`,
      async (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            runId,
            runVersion: 2,
            proposalVersion: 1,
            immutableArtifactChecksum: "e".repeat(64),
            selectionFingerprint: "1".repeat(64),
            selectedItemIds: [
              "55555555-5555-4555-8555-555555555555",
              "77777777-7777-4777-8777-777777777777",
              "99999999-9999-4999-8999-999999999999",
            ],
            proposal,
          }),
        }),
    );
    await page.route(
      `**/api/movement/coordinator/${runId}/apply`,
      async (route) =>
        route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            created: true,
            result: {
              items: [
                {
                  kind: "project",
                  targetId: "66666666-6666-4666-8666-666666666666",
                },
              ],
            },
          }),
        }),
    );
    await page.goto("/movement?mode=coordinator");
    await page.getByLabel("Goal").fill("Plan the next step");
    await page.getByRole("button", { name: "Review scope" }).click();
    await page.getByRole("button", { name: "Create proposal" }).click();
    await expect.poll(() => runDetailCalls).toBeGreaterThanOrEqual(2);
    await expect(
      page.getByRole("heading", { name: "Plan the next step" }),
    ).toBeVisible();
    await expect(page.getByText("Destination: new_project")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Project · new" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Project · Garden project" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Quest · Old beds" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Compare existing quest" }),
    ).toHaveAttribute("href", "/tasks/88888888-8888-4888-8888-888888888888");
    await expect(
      page.getByText("Proposed Updated beds · existing Old beds"),
    ).toBeVisible();
    await expect(
      page.getByText("add prerequisite: Prepare beds → Old beds"),
    ).toBeVisible();
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth + 1,
          ),
        )
        .toBe(true);
    }
    await page.setViewportSize(
      testInfo.project.name === "phone"
        ? { width: 393, height: 844 }
        : { width: 1366, height: 900 },
    );
    await page
      .getByRole("button", { name: "Preview selected changes" })
      .click();
    await expect(
      page.getByText("Selection preview current", { exact: false }),
    ).toBeVisible();
    if (process.env.M17_SCREENSHOTS === "1") {
      const width = testInfo.project.name === "phone" ? 393 : 1440;
      await page.setViewportSize({ width, height: width === 393 ? 844 : 900 });
      await mkdir("output/playwright", { recursive: true });
      await page.screenshot({
        path: `output/playwright/m17-coordinator-${width}.png`,
        fullPage: true,
        scale: "css",
      });
    }
    await page.getByRole("button", { name: "Accept selected edits" }).click();
    await expect(
      page.getByText("Accepting the selection is separate", { exact: false }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Apply once" }).click();
    await expect(
      page.getByText("Selected coordinator changes applied once."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open project" }),
    ).toHaveAttribute(
      "href",
      "/quests/projects/66666666-6666-4666-8666-666666666666",
    );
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
