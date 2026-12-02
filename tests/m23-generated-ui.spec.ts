import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test.describe("M23 generated collection rule UI", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL) ||
        !process.env.TEST_DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Use a disposable local database.",
    );
  });

  test("previews an optional-source stage rule and confirms the exact refresh", async ({
    page,
    request,
  }, testInfo) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    let collectionId: string | undefined;
    let previewRequest: Record<string, unknown> | undefined;
    let actionRequest: Record<string, unknown> | undefined;
    try {
      const created = await request.post("/api/collections", {
        data: { name: "M23 generated UI", requestId: crypto.randomUUID() },
      });
      expect(created.status()).toBe(200);
      const initial = (await created.json()).collection as {
        id: string;
        version: number;
        members: unknown[];
        name: string;
        status: "active";
        updatedAt: string;
      };
      collectionId = initial.id;

      await page.route(
        `**/api/collections/${collectionId}/generated-preview`,
        async (route) => {
          previewRequest = route.request().postDataJSON() as Record<
            string,
            unknown
          >;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              status: "ok",
              filterFingerprint: "a".repeat(64),
              sourceEvidence: {
                status: "resolved",
                sourceItemId: null,
                sourceItemVersion: null,
                queryChecksum: "b".repeat(64),
                queryText: { redacted: true, byteLength: 0 },
                unmappedProperties: [],
              },
              preview: {
                collectionVersion: initial.version,
                sourceEvidenceChecksum: "b".repeat(64),
                candidateFingerprint: "c".repeat(64),
                previewFingerprint: "d".repeat(64),
                candidates: { items: [] },
                diff: { add: [], retain: [], remove: [], move: [] },
                limited: false,
              },
            }),
          });
        },
      );
      await page.route(
        `**/api/collections/${collectionId}/actions`,
        async (route) => {
          const payload = route.request().postDataJSON() as Record<
            string,
            unknown
          >;
          if (payload.action === "generated_refresh") {
            actionRequest = payload;
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                collection: {
                  ...initial,
                  version: initial.version + 1,
                  generated: {
                    collectionId: initial.id,
                    collectionVersion: initial.version + 1,
                    definition: {
                      version: 1,
                      kind: "property-filter",
                      clauses: [
                        {
                          property: "stage",
                          operator: "equals",
                          value: "ready",
                        },
                      ],
                      sort: [{ property: "priority", direction: "desc" }],
                      limit: 100,
                    },
                    filterFingerprint: "a".repeat(64),
                    sourceEvidence: {
                      status: "resolved",
                      queryChecksum: "b".repeat(64),
                      queryText: { redacted: true, byteLength: 0 },
                      sourceItemId: null,
                      sourceItemVersion: null,
                      sourceItemChecksum: null,
                      unmappedProperties: [],
                    },
                    sourceEvidenceChecksum: "b".repeat(64),
                    previewFingerprint: "d".repeat(64),
                    refreshedAt: new Date().toISOString(),
                  },
                },
              }),
            });
            return;
          }
          await route.continue();
        },
      );

      for (const width of [320, 393, 768, 1024, 1440]) {
        previewRequest = undefined;
        actionRequest = undefined;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/collections/${collectionId}`);
        await expect(
          page.getByRole("heading", {
            name: "Generated review rule",
            exact: true,
          }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Edit rule" }).click();
        if (
          process.env.M23_SCREENSHOTS === "1" &&
          (width === 393 || width === 1440)
        ) {
          await page.screenshot({
            path: testInfo.outputPath(`m23-generated-${width}.png`),
            fullPage: true,
          });
        }
        await page.getByLabel("Review stage", { exact: true }).fill(" ready ");
        await page
          .getByLabel("Priority order", { exact: true })
          .selectOption("desc");
        await page.getByRole("button", { name: "Preview changes" }).click();
        await expect(page.getByText("Preview ready")).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Confirm refresh" }),
        ).toBeDisabled();
        await expect
          .poll(() => previewRequest)
          .toEqual({
            definition: {
              version: 1,
              kind: "property-filter",
              clauses: [
                { property: "stage", operator: "equals", value: "ready" },
              ],
              sort: [{ property: "priority", direction: "desc" }],
              limit: 100,
            },
          });
        await page.getByLabel("I reviewed these exact changes.").check();
        await page.getByRole("button", { name: "Confirm refresh" }).click();
        await expect.poll(() => actionRequest?.confirmed).toBe(true);
        expect(actionRequest).toMatchObject({
          action: "generated_refresh",
          confirmed: true,
          definition: {
            clauses: [
              { property: "stage", operator: "equals", value: "ready" },
            ],
            sort: [{ property: "priority", direction: "desc" }],
            limit: 100,
          },
          sourceEvidence: { sourceItemId: null },
        });
        const editRule = page.getByRole("button", {
          name: "Edit rule",
        });
        await expect(editRule).toBeVisible();
        await expect(editRule).toHaveAttribute("aria-expanded", "false");
        await editRule.focus();
        await page.keyboard.press("Enter");
        const hideRule = page.getByRole("button", { name: "Hide rule editor" });
        await expect(hideRule).toHaveAttribute("aria-expanded", "true");
        await expect(hideRule).toBeFocused();
        await expect(
          page.getByLabel("Review stage", { exact: true }),
        ).toBeVisible();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      }
    } finally {
      if (collectionId) {
        await sql`DELETE FROM review_collection_action_receipts WHERE collection_id=${collectionId}`;
        await sql`DELETE FROM review_collection_members WHERE collection_id=${collectionId}`;
        await sql`DELETE FROM review_collections WHERE id=${collectionId}`;
      }
      await sql.end();
    }
  });

  test("persists a reviewed stage rule, saved refresh, order, and decisions", async ({
    page,
    request,
  }, testInfo) => {
    test.skip(
      process.env.MOMENTUM_M23_GENERATED_SCHEMA_TEST !== "1",
      "Run only with the disposable generated-collection schema enabled.",
    );
    const runId = crypto.randomUUID();
    const stage = `ready-${runId}`;
    if (testInfo.project.name === "desktop")
      await page.setViewportSize({ width: 1440, height: 900 });
    const titles = [0, 1, 2].map(
      (index) => `M23 generated ${runId} note ${index}`,
    );
    const priorities = [10, 20, 30];
    const items: { id: string; version: number; title: string }[] = [];
    for (const title of titles) {
      const response = await request.post("/api/library", {
        data: { text: title, requestId: crypto.randomUUID() },
      });
      expect(response.status()).toBe(201);
      const item = (await response.json()).item as {
        id: string;
        version: number;
        title: string;
      };
      items.push(item);
    }
    for (const [index, item] of items.entries()) {
      await page.goto(`/library/${item.id}`);
      await page.getByRole("button", { name: "Edit details" }).click();
      await page.getByLabel("Review stage (optional)").fill(stage);
      await page
        .getByLabel("Review priority (1–999, optional)")
        .fill(String(priorities[index]));
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().includes(`/api/library/${item.id}`) &&
            response.request().method() === "PATCH" &&
            response.status() === 200,
        ),
        page.getByRole("button", { name: "Done" }).click(),
      ]);
    }

    const created = await request.post("/api/collections", {
      data: { name: `M23 generated ${runId}`, requestId: crypto.randomUUID() },
    });
    expect(created.status()).toBe(200);
    const collection = (await created.json()).collection as { id: string };
    await page.goto(`/collections/${collection.id}`);
    await page.getByRole("button", { name: "Edit rule" }).click();
    await page.getByLabel("Review stage", { exact: true }).fill(stage);
    await page
      .getByLabel("Priority order", { exact: true })
      .selectOption("asc");
    await page.getByRole("button", { name: "Preview changes" }).click();
    await expect(page.getByText("Preview ready")).toBeVisible();
    await page.getByLabel("I reviewed these exact changes.").check();
    await page.getByRole("button", { name: "Confirm refresh" }).click();
    await expect(
      page.getByRole("link", { name: titles[0], exact: true }),
    ).toBeVisible();
    const members = page.getByRole("list", { name: "Collection items" });
    await expect(members.getByRole("link")).toHaveText(titles);
    const generatedFirstRow = members.getByRole("listitem").filter({
      has: page.getByRole("link", { name: titles[0], exact: true }),
    });
    await expect(
      generatedFirstRow.getByRole("button", {
        name: `Move ${titles[0]} up`,
      }),
    ).toBeDisabled();
    await expect(
      generatedFirstRow.getByRole("button", { name: "Remove" }),
    ).toBeDisabled();
    await expect(
      generatedFirstRow.getByText("Rule-controlled order"),
    ).toBeVisible();

    const firstRow = members.getByRole("listitem").filter({
      has: page.getByRole("link", { name: titles[0], exact: true }),
    });
    const accept = firstRow.getByRole("button", {
      name: "Accept",
      exact: true,
    });
    await accept.focus();
    await page.keyboard.press("Enter");
    await expect(
      firstRow.getByText(/saved version \d+ · accepted$/),
    ).toBeVisible();

    await page.goto(`/library/${items[2].id}`);
    await page.getByRole("button", { name: "Edit details" }).click();
    await page.getByLabel("Review priority (1–999, optional)").fill("5");
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes(`/api/library/${items[2].id}`) &&
          response.request().method() === "PATCH" &&
          response.status() === 200,
      ),
      page.getByRole("button", { name: "Done" }).click(),
    ]);

    await page.goto(`/collections/${collection.id}`);
    await page
      .getByRole("button", { name: "Refresh using saved rule" })
      .click();
    await expect(members.getByRole("link")).toHaveText([
      titles[2],
      titles[0],
      titles[1],
    ]);
    await expect(
      members
        .getByRole("listitem")
        .filter({
          has: page.getByRole("link", { name: titles[0], exact: true }),
        })
        .getByText(/saved version \d+ · accepted$/),
    ).toBeVisible();

    await page.reload();
    await expect(
      page.getByRole("link", { name: titles[2], exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Collection items" }).getByRole("link"),
    ).toHaveText([titles[2], titles[0], titles[1]]);
    await expect(
      page
        .getByRole("list", { name: "Collection items" })
        .getByRole("listitem")
        .filter({
          has: page.getByRole("link", { name: titles[0], exact: true }),
        })
        .getByText(/saved version \d+ · accepted$/),
    ).toBeVisible();
    const accessibility = await new AxeBuilder({ page }).analyze();
    expect(accessibility.violations).toEqual([]);
    if (process.env.M23_SCREENSHOTS === "1") {
      await page.screenshot({
        path: testInfo.outputPath(
          `m23-generated-populated-${testInfo.project.name}.png`,
        ),
        fullPage: true,
      });
    }
  });
});
