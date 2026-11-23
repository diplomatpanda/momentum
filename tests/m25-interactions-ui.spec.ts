import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "M25 interaction UI checks require one local disposable database.",
  );
});

function id() {
  return crypto.randomUUID();
}

test("discloses interactions, preserves stale drafts, and manages canonical links", async ({
  page,
  request,
}) => {
  const suffix = id();
  const personResponse = await request.post("/api/people", {
    data: { requestId: id(), displayName: `M25 UI Person ${suffix}` },
  });
  expect(personResponse.status()).toBe(201);
  const person = (await personResponse.json()).person as { id: string };
  const sourceResponse = await request.post("/api/library", {
    data: { requestId: id(), text: `M25 UI source ${suffix}` },
  });
  expect(sourceResponse.status()).toBe(201);
  const source = (await sourceResponse.json()).item as {
    id: string;
    version: number;
  };
  const projectResponse = await request.post("/api/projects", {
    data: { requestId: id(), name: `M25 UI project ${suffix}` },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as { id: string };

  await page.goto("/library?view=people");
  const card = page
    .locator(".people-card")
    .filter({ hasText: `M25 UI Person ${suffix}` });
  await expect(card).toBeVisible();
  const disclosure = card.getByRole("button", {
    name: "Interactions and related work",
  });
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await expect(
    card.getByRole("heading", { name: "Interactions" }),
  ).toBeVisible();

  await card.getByRole("button", { name: "Add interaction" }).click();
  await card.getByLabel("Occurred at").fill("2026-11-23T15:00");
  await card.getByLabel("Channel").fill("email");
  await card.getByLabel("Summary").fill("First synthetic interaction");
  await card.getByLabel("Source note (optional)").selectOption(source.id);
  await card.getByRole("button", { name: "Save interaction" }).click();
  await expect(card.getByText("First synthetic interaction")).toBeVisible();
  await expect(
    card.getByRole("link", { name: /Source note: M25 UI source/ }),
  ).toBeVisible();

  const interactionResponse = await request.get(
    `/api/people/${person.id}/interactions`,
  );
  const interaction = (await interactionResponse.json()).interactions[0] as {
    id: string;
    version: number;
  };
  await card.getByRole("button", { name: "Edit interaction" }).click();
  await card.getByLabel("Summary").fill("My preserved draft");
  const outside = await request.patch(
    `/api/people/${person.id}/interactions/${interaction.id}`,
    { data: { version: interaction.version, summary: "Outside correction" } },
  );
  expect(outside.ok()).toBeTruthy();
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card.getByText("Your draft is preserved.")).toBeVisible();
  await expect(card.getByLabel("Summary")).toHaveValue("My preserved draft");
  await card.getByRole("button", { name: "Retry my draft" }).click();
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card.getByText("My preserved draft")).toBeVisible();

  await card.getByLabel("Link type").selectOption("project");
  await card.getByLabel("Canonical target").selectOption(project.id);
  await card.getByRole("button", { name: "Add canonical link" }).click();
  await expect(
    card.getByRole("link", { name: `M25 UI project ${suffix}` }),
  ).toBeVisible();
  await card.getByRole("button", { name: "Remove link" }).click();
  await card.getByRole("button", { name: "Confirm remove" }).click();
  await expect(
    card.getByRole("link", { name: `M25 UI project ${suffix}` }),
  ).toHaveCount(0);

  await page.setViewportSize({ width: 393, height: 852 });
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
});
