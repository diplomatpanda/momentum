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
  ).toHaveAttribute("href", `/library?view=people#person-${person.id}`);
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
  await followUps
    .getByRole("button", { name: "Complete", exact: true })
    .click();
  await expect(
    followUps.getByText("No follow-ups in this view.", { exact: true }),
  ).toBeVisible();
  await expect(heading).toBeFocused();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
});
