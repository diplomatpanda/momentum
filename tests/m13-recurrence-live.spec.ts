import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

function integrationReady(baseURL: string | undefined) {
  const databaseName = process.env.DATABASE_URL
    ? new URL(process.env.DATABASE_URL).pathname.slice(1)
    : "";
  return Boolean(
    baseURL &&
    new URL(baseURL).hostname === "127.0.0.1" &&
    process.env.M13_RECURRENCE_LIVE === "1" &&
    process.env.TEST_DATABASE_URL &&
    process.env.TEST_DATABASE_URL === process.env.DATABASE_URL &&
    /^momentum_(?:verify|m13_browser)_[0-9a-f]{32}$/.test(databaseName),
  );
}

function dateAt(offset: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function addDays(value: string, amount: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

async function createTemplateThroughUi(page: Page, name: string) {
  await page.goto("/quests");
  await page.getByText("Planning tools", { exact: true }).click();
  await page.getByRole("button", { name: "New project template" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "New project template" }),
  ).toBeVisible();
  await dialog.getByLabel("Template name").fill(name);
  await dialog
    .getByLabel("Description")
    .fill("Disposable browser recurrence fixture.");
  await dialog
    .getByLabel("Ordered quest titles")
    .fill("Review one recurring date");
  await dialog.getByRole("button", { name: "Save template" }).click();
  await expect(dialog).toBeHidden();
}

async function readJson(
  response: Awaited<ReturnType<APIRequestContext["get"]>>,
) {
  // The proof inspects several intentionally different API response shapes.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await response.json()) as Record<string, any>;
}

test.describe("M13 recurrence live browser proof", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ baseURL }, testInfo) => {
    test.skip(
      !integrationReady(baseURL),
      `Set M13_RECURRENCE_LIVE=1 with the supplied loopback disposable DB for ${testInfo.project.name}.`,
    );
    test.skip(
      testInfo.project.name !== "desktop",
      "Live mutation runs once on desktop; screenshots cover both widths.",
    );
  });

  test("uses real recurrence routes for create, one-date actions, links, refresh, and series edit", async ({
    page,
    request,
  }) => {
    const templateName = `M13 live recurrence ${crypto.randomUUID()}`;
    await createTemplateThroughUi(page, templateName);
    const templatesResponse = await request.get("/api/templates/projects");
    expect(templatesResponse.ok()).toBeTruthy();
    const templates = await readJson(templatesResponse);
    const template = (
      templates.templates as Array<{
        id: string;
        version: number;
        name: string;
      }>
    ).find((item) => item.name === templateName);
    expect(template).toBeTruthy();

    const schedule = {
      timezone: "UTC",
      startDate: dateAt(0),
      endDate: null,
      frequency: "daily",
      interval: 1,
      dueOffsetDays: 0,
    } as const;
    const previewResponse = await request.post("/api/recurrences/preview", {
      data: {
        mode: "project",
        templateId: template!.id,
        templateVersion: template!.version,
        schedule,
        evaluationDate: dateAt(0),
        count: 5,
        horizonDays: 5,
      },
    });
    expect(previewResponse.status()).toBe(200);
    const preview = await readJson(previewResponse);
    expect(preview.occurrences.length).toBeGreaterThanOrEqual(3);

    const createResponse = await request.post("/api/recurrences", {
      data: {
        requestId: crypto.randomUUID(),
        mode: "project",
        templateId: template!.id,
        templateVersion: template!.version,
        schedule,
        previewFingerprint: preview.fingerprint,
      },
    });
    expect([200, 201]).toContain(createResponse.status());
    const created = await readJson(createResponse);
    const recurrenceId = String(
      created.recurrence?.id ??
        created.receipt?.recurrenceId ??
        created.recurrenceId,
    );
    expect(recurrenceId).toMatch(/^[0-9a-f-]{36}$/);

    const initialHistoryResponse = await request.get(
      `/api/recurrences/${recurrenceId}`,
    );
    expect(initialHistoryResponse.status()).toBe(200);
    const initialHistory = await readJson(initialHistoryResponse);
    expect(initialHistory.occurrences).toEqual([]);

    const rows = preview.occurrences as Array<{
      occurrenceKey: string;
      originalScheduledOn: string;
    }>;
    const occurrenceKeys = rows.map((row) => ({
      ...row,
      occurrenceKey: `${recurrenceId}:${row.originalScheduledOn}`,
    }));
    const materializePreviewResponse = await request.get(
      `/api/recurrences/${recurrenceId}/occurrences/${encodeURIComponent(occurrenceKeys[0].occurrenceKey)}/preview`,
    );
    expect(materializePreviewResponse.status()).toBe(200);
    const materializePreview = await readJson(materializePreviewResponse);
    expect(materializePreview.occurrenceVersion).toBeNull();
    const materializeBody = {
      requestId: crypto.randomUUID(),
      occurrenceKey: occurrenceKeys[0].occurrenceKey,
      recurrenceVersion: materializePreview.recurrenceVersion,
      occurrenceVersion: null,
      previewFingerprint: materializePreview.fingerprint,
    };
    const materializeResponse = await request.post(
      `/api/recurrences/${recurrenceId}/occurrences`,
      { data: materializeBody },
    );
    expect(materializeResponse.status()).toBe(201);
    const materialized = await readJson(materializeResponse);
    expect(materialized.occurrence.state).toBe("materialized");
    expect(materialized.receipt.projectId).toBeTruthy();
    expect(
      (
        await request.get(`/quests/projects/${materialized.receipt.projectId}`)
      ).status(),
    ).toBe(200);
    const materializeReplay = await request.post(
      `/api/recurrences/${recurrenceId}/occurrences`,
      { data: materializeBody },
    );
    expect(materializeReplay.status()).toBe(200);
    expect((await readJson(materializeReplay)).replayed).toBe(true);

    const skipPreviewResponse = await request.post(
      `/api/recurrences/${recurrenceId}/occurrences/${encodeURIComponent(occurrenceKeys[1].occurrenceKey)}/preview`,
      {
        data: {
          action: "skip",
          reason: "No capacity in this disposable proof.",
        },
      },
    );
    expect(skipPreviewResponse.status()).toBe(200);
    const skipPreview = await readJson(skipPreviewResponse);
    expect(skipPreview.occurrenceVersion).toBeNull();
    const skipResponse = await request.post(
      `/api/recurrences/${recurrenceId}/occurrences/${encodeURIComponent(occurrenceKeys[1].occurrenceKey)}/skip`,
      {
        data: {
          requestId: crypto.randomUUID(),
          recurrenceVersion: skipPreview.recurrenceVersion,
          occurrenceVersion: null,
          previewFingerprint: skipPreview.fingerprint,
          reason: "No capacity in this disposable proof.",
        },
      },
    );
    expect(skipResponse.status()).toBe(200);
    expect((await readJson(skipResponse)).occurrence.state).toBe("skipped");

    const rescheduleDate = addDays(occurrenceKeys[2].originalScheduledOn, 10);
    const reschedulePreviewResponse = await request.post(
      `/api/recurrences/${recurrenceId}/occurrences/${encodeURIComponent(occurrenceKeys[2].occurrenceKey)}/preview`,
      { data: { action: "reschedule", effectiveScheduledOn: rescheduleDate } },
    );
    expect(reschedulePreviewResponse.status()).toBe(200);
    const reschedulePreview = await readJson(reschedulePreviewResponse);
    const rescheduleResponse = await request.post(
      `/api/recurrences/${recurrenceId}/occurrences/${encodeURIComponent(occurrenceKeys[2].occurrenceKey)}/reschedule`,
      {
        data: {
          requestId: crypto.randomUUID(),
          recurrenceVersion: reschedulePreview.recurrenceVersion,
          occurrenceVersion: null,
          previewFingerprint: reschedulePreview.fingerprint,
          effectiveScheduledOn: rescheduleDate,
        },
      },
    );
    expect(rescheduleResponse.status()).toBe(200);
    expect(
      (await readJson(rescheduleResponse)).occurrence.effectiveScheduledOn,
    ).toBe(rescheduleDate);

    const historyResponse = await request.get(
      `/api/recurrences/${recurrenceId}`,
    );
    const history = await readJson(historyResponse);
    expect(
      history.occurrences.map(
        (occurrence: { state: string }) => occurrence.state,
      ),
    ).toEqual(expect.arrayContaining(["materialized", "skipped"]));
    expect(
      history.events.map((event: { eventType: string }) => event.eventType),
    ).toEqual(
      expect.arrayContaining([
        "recurrence_occurrence_materialized",
        "recurrence_occurrence_skipped",
        "recurrence_occurrence_rescheduled",
      ]),
    );

    const effectiveFrom = addDays(
      occurrenceKeys[occurrenceKeys.length - 1].originalScheduledOn,
      1,
    );
    const updateSchedule = { ...schedule, startDate: effectiveFrom };
    const updatePreviewResponse = await request.post(
      `/api/recurrences/${recurrenceId}/preview-update`,
      {
        data: {
          recurrenceVersion: history.recurrence.version,
          templateId: template!.id,
          templateVersion: template!.version,
          targetProjectId: null,
          targetProjectVersion: null,
          schedule: updateSchedule,
          effectiveFrom,
        },
      },
    );
    expect(updatePreviewResponse.status()).toBe(200);
    const updatePreview = await readJson(updatePreviewResponse);
    const updateBody = {
      requestId: crypto.randomUUID(),
      previewFingerprint: updatePreview.fingerprint,
      recurrenceVersion: history.recurrence.version,
      templateId: template!.id,
      templateVersion: template!.version,
      targetProjectId: null,
      targetProjectVersion: null,
      schedule: updateSchedule,
      effectiveFrom,
    };
    const updateResponse = await request.post(
      `/api/recurrences/${recurrenceId}/update`,
      { data: updateBody },
    );
    expect(updateResponse.status()).toBe(201);
    expect((await readJson(updateResponse)).recurrence.version).toBe(
      history.recurrence.version + 1,
    );
    const updateReplay = await request.post(
      `/api/recurrences/${recurrenceId}/update`,
      { data: updateBody },
    );
    expect(updateReplay.status()).toBe(200);
    expect((await readJson(updateReplay)).replayed).toBe(true);

    await page.goto("/quests/recurrence");
    await expect(
      page.getByRole("heading", { name: "Recurrence" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: new RegExp(templateName) }),
    ).toBeVisible();
    await page.getByRole("button", { name: new RegExp(templateName) }).click();
    await expect(
      page.getByRole("button", { name: "Review date" }).first(),
    ).toBeVisible();
    const skippedHistory = page
      .locator(".recurrence-history li")
      .filter({ hasText: "skipped" });
    await expect(
      skippedHistory.getByRole("button", { name: "Reschedule" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Review date" }).first().click();
    await expect(
      page.getByRole("heading", { name: "Review this date" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Confirm create" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(
      page.getByRole("link", { name: "Open project" }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("link", { name: "Open project" }),
    ).toBeVisible();

    for (const width of [393, 1440]) {
      await page.setViewportSize({ width, height: width === 393 ? 844 : 900 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (process.env.M13_RECURRENCE_SCREENSHOTS === "1") {
        await page.screenshot({
          path: `output/playwright/m13-recurrence-live-${width}.png`,
          fullPage: true,
        });
      }
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(results.violations.map((violation) => violation.id)).toEqual([]);
    }

    await page.route(`**/api/recurrences/${recurrenceId}`, async (route) => {
      const response = await route.fetch();
      const saved = await response.json();
      await route.fulfill({
        response,
        json: {
          ...saved,
          dates: [],
          occurrences: saved.occurrences.filter(
            (row: { state: string }) => row.state !== "pending",
          ),
        },
      });
    });
    await page.reload();
    await expect(
      page.getByText("No pending dates in the review window."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Review date" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: "Skip", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Open project" }),
    ).toBeVisible();
  });
});
