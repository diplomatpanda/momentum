import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Follow-up UI checks require one local disposable database.",
  );
});

test("renders and completes an overdue next action at phone and desktop widths", async ({
  page,
  request,
}) => {
  const daysAhead = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const snoozedUntil = daysAhead(2);
  const rescheduledOn = daysAhead(3);
  const personResponse = await request.post("/api/people", {
    data: {
      requestId: crypto.randomUUID(),
      displayName: `M25 UI follow-up ${crypto.randomUUID()}`,
    },
  });
  expect(personResponse.status()).toBe(201);
  const person = (await personResponse.json()).person as {
    id: string;
    displayName: string;
  };
  const interactionResponse = await request.post(
    `/api/people/${person.id}/interactions`,
    {
      data: {
        requestId: crypto.randomUUID(),
        occurredAt: "2026-11-23T15:00:00.000Z",
        summary: "Browser overdue follow-up",
        channel: "note",
        followUpOn: "2026-11-01",
      },
    },
  );
  expect(interactionResponse.status()).toBe(201);
  await page.goto("/library?view=people");
  const followUps = page.getByRole("region", { name: "Follow-ups" });
  const heading = followUps.getByRole("heading", { name: "Follow-ups" });
  await expect(heading).toBeVisible();
  await expect(
    followUps.getByRole("link", { name: person.displayName }),
  ).toHaveAttribute(
    "href",
    `/library?view=people&person=${person.id}#person-${person.id}`,
  );
  await page.setViewportSize({ width: 393, height: 844 });
  const filters = followUps.getByRole("group", { name: "Follow-up view" });
  const filterLayout = await filters
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { y, height, width } = button.getBoundingClientRect();
        return { y, height, width };
      }),
    );
  expect(filterLayout).toHaveLength(4);
  expect(new Set(filterLayout.map(({ y }) => y)).size).toBe(1);
  expect(
    filterLayout.every(({ height, width }) => height >= 44 && width >= 44),
  ).toBe(true);
  await filters.getByRole("button", { name: "Overdue" }).focus();
  await page.keyboard.press("Tab");
  await expect(filters.getByRole("button", { name: "Today" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Overdue" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Today" }).click();
  await expect(page.getByRole("button", { name: "Today" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Upcoming" }).click();
  await expect(page.getByRole("button", { name: "Upcoming" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Overdue" }).click();
  const selected = followUps
    .getByRole("article")
    .filter({ hasText: person.displayName });
  await selected.getByLabel("Snooze or reschedule date").fill(snoozedUntil);
  await selected.getByRole("button", { name: "Snooze", exact: true }).click();
  await expect(selected).toHaveCount(0);
  await expect(heading).toBeFocused();
  await page.goto(`/library?view=people&person=${person.id}`);
  const personCard = page.locator(`#person-${person.id}`);
  const interactionCard = personCard
    .locator("article.interaction-card")
    .filter({ hasText: "Browser overdue follow-up" });
  await expect(interactionCard).toContainText("Follow-up: Snoozed");
  await expect(interactionCard).toContainText("Snoozed until " + snoozedUntil);
  const personDate = interactionCard.getByLabel("New action date");
  await personDate.fill(rescheduledOn);
  await interactionCard
    .getByRole("button", { name: "Reschedule", exact: true })
    .click();
  await expect(interactionCard).toContainText("Follow-up: Pending");
  await expect(
    personCard
      .getByRole("status")
      .filter({ hasText: "Follow-up rescheduled." }),
  ).toBeFocused();
  await interactionCard
    .getByRole("button", { name: "Complete with note", exact: true })
    .click();
  await interactionCard.getByLabel("Result channel").fill("email");
  await interactionCard
    .getByLabel("Result summary")
    .fill("Sent the requested update");
  await interactionCard
    .getByRole("button", { name: "Complete and save note", exact: true })
    .click();
  await expect(interactionCard).toContainText("Follow-up: Completed");
  await expect(
    personCard.getByRole("status").filter({ hasText: "Follow-up completed." }),
  ).toBeFocused();
  await expect(
    interactionCard.getByRole("button", { name: "Complete", exact: true }),
  ).toHaveCount(0);
  const resultingInteractions = (
    await (await request.get(`/api/people/${person.id}/interactions`)).json()
  ).interactions as Array<{ summary: string }>;
  expect(
    resultingInteractions.filter(
      ({ summary }) => summary === "Sent the requested update",
    ),
  ).toHaveLength(1);
  await page.getByRole("button", { name: "Completed" }).click();
  await expect(followUps.getByText(/Completed/).last()).toBeVisible();
  await expect(
    followUps.getByRole("link", { name: person.displayName }),
  ).toHaveAttribute(
    "href",
    `/library?view=people&person=${person.id}#person-${person.id}`,
  );
  await page.goto(`/library?view=people&person=${person.id}`);
  const completedPersonCard = page.locator(`#person-${person.id}`);
  await expect(completedPersonCard).toBeFocused();
  await expect(completedPersonCard).toContainText("Follow-up: Completed");

  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 393, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(page.locator(".people-view")).toBeVisible();
    expect(
      await page.evaluate(
        () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
  for (const width of [393, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const { violations } = await new AxeBuilder({ page })
      .include('[aria-labelledby="next-action-title"]')
      .analyze();
    expect(violations).toEqual([]);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
});

test("shows explicitly linked quest People without contact fields", async ({
  page,
  request,
}) => {
  const personResponse = await request.post("/api/people", {
    data: {
      requestId: crypto.randomUUID(),
      displayName: `M25 quest person ${crypto.randomUUID()}`,
      organization: "M25 fixture organization",
      contactChannels: [{ kind: "email", value: "private@example.test" }],
    },
  });
  expect(personResponse.status()).toBe(201);
  const person = (await personResponse.json()).person as {
    id: string;
    displayName: string;
  };
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `M25 linked quest ${crypto.randomUUID()}`,
    },
  });
  expect(questResponse.status()).toBe(201);
  const quest = (await questResponse.json()).quest as { id: string };
  const relationshipResponse = await request.post(
    `/api/people/${person.id}/relationships`,
    {
      data: {
        requestId: crypto.randomUUID(),
        targetKind: "quest",
        targetId: quest.id,
      },
    },
  );
  expect(relationshipResponse.status()).toBe(201);

  await page.goto(`/quests/${quest.id}`);
  const people = page.getByRole("region", { name: "People" });
  await expect(
    people.getByRole("link", { name: person.displayName }),
  ).toHaveAttribute(
    "href",
    `/library?view=people&person=${person.id}#person-${person.id}`,
  );
  await expect(people).toContainText("M25 fixture organization");
  await expect(people).not.toContainText("private@example.test");
});
