import { expect, test } from "@playwright/test";

test("People target selection owns stale reads, failures, editing, and focus", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const personId = "11111111-1111-4111-8111-111111111111";
  const interactionId = "22222222-2222-4222-8222-222222222222";
  let savedSummary = "Initial conversation";

  await page.route(/\/api\/people(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        people: [
          {
            id: personId,
            requestId: "33333333-3333-4333-8333-333333333333",
            displayName: "Target Tester",
            organization: "Momentum",
            notes: "",
            version: 1,
            contactChannels: [],
            aliases: [],
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/people\/candidates(?:\?.*)?$/, (route) =>
    route.fulfill({ json: { candidates: [] } }),
  );
  await page.route(`**/api/people/${personId}/interactions`, async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as { summary: string };
      savedSummary = body.summary;
      return route.fulfill({
        json: {
          interaction: {
            id: interactionId,
            occurredAt: "2026-11-30T12:00:00.000Z",
            summary: savedSummary,
            channel: "email",
            followUpOn: null,
            followUpStatus: "none",
            followUpSnoozedUntil: null,
            followUpCompletedAt: null,
            sourceItemId: null,
            sourceItemVersion: null,
            version: 2,
            provenanceCount: 0,
          },
        },
      });
    }
    return route.fulfill({
      json: {
        interactions: [
          {
            id: interactionId,
            occurredAt: "2026-11-30T12:00:00.000Z",
            summary: savedSummary,
            channel: "email",
            followUpOn: null,
            followUpStatus: "none",
            followUpSnoozedUntil: null,
            followUpCompletedAt: null,
            sourceItemId: null,
            sourceItemVersion: null,
            version: savedSummary === "Initial conversation" ? 1 : 2,
            provenanceCount: 0,
          },
        ],
      },
    });
  });
  await page.route(`**/api/people/${personId}/relationships`, (route) =>
    route.fulfill({
      json: { relationships: { library: [], projects: [], quests: [] } },
    }),
  );
  await page.route("**/api/people/targets**", async (route) => {
    const url = new URL(route.request().url());
    const kind = url.searchParams.get("kind");
    const query = url.searchParams.get("q");
    if (kind === "quest")
      return route.fulfill({ status: 503, json: { error: "offline" } });
    if (kind === "project" && query === "old") {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return route.fulfill({
        json: { targets: [{ id: "old", title: "Old result" }] },
      });
    }
    if (kind === "project" && query === "new")
      return route.fulfill({
        json: { targets: [{ id: "new", title: "New result" }] },
      });
    return route.fulfill({
      json: { targets: [{ id: "library", title: "Library source" }] },
    });
  });

  await page.goto(`/library?view=people&person=${personId}`);
  await expect(page.getByRole("heading", { name: "Interactions" })).toBeVisible(
    { timeout: 30_000 },
  );
  await page.getByLabel("Link type").selectOption("project");
  await page.getByLabel("Search canonical targets").fill("old");
  await page.getByLabel("Search canonical targets").fill("new");
  await expect(page.getByRole("option", { name: "New result" })).toHaveCount(1);
  await expect(page.getByRole("option", { name: "Old result" })).toHaveCount(0);

  await page.getByLabel("Link type").selectOption("quest");
  await expect(page.locator('p[role="alert"]')).toContainText(
    "Canonical targets could not be loaded",
  );
  await expect(
    page.getByRole("button", { name: "Retry target list" }),
  ).toBeFocused();

  await page.getByRole("button", { name: "Edit interaction" }).click();
  await page.getByLabel("Summary").fill("Edited conversation");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByText("Edited conversation", { exact: true }),
  ).toBeVisible();
});
