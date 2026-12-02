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

test("removes follow-up controls while preserving existing follow-up data through edits", async ({
  page,
  request,
}) => {
  const suffix = crypto.randomUUID();
  const personResponse = await request.post("/api/people", {
    data: {
      requestId: crypto.randomUUID(),
      displayName: `M25 preserved follow-up ${suffix}`,
    },
  });
  expect(personResponse.status()).toBe(201);
  const person = (await personResponse.json()).person as { id: string };
  const interactionResponse = await request.post(
    `/api/people/${person.id}/interactions`,
    {
      data: {
        requestId: crypto.randomUUID(),
        occurredAt: "2026-11-23T15:00:00.000Z",
        summary: "Existing interaction with follow-up",
        channel: "note",
        followUpOn: "2026-12-01",
      },
    },
  );
  expect(interactionResponse.status()).toBe(201);
  const createdInteraction = (await interactionResponse.json()).interaction as {
    id: string;
    followUpOn: string | null;
  };
  expect(createdInteraction.followUpOn).toBe("2026-12-01");

  await page.goto(
    `/library?view=people&person=${person.id}#person-${person.id}`,
  );
  const card = page.locator(`#person-${person.id}`);
  await expect(card).toBeVisible();
  await page.goto("/library?view=people");
  const listCard = page.locator(`#person-${person.id}`);
  await expect(listCard).toBeVisible();
  await listCard
    .getByRole("button", { name: "Interactions and related work" })
    .click();
  await expect(
    listCard.getByRole("heading", { name: "Interactions" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Follow-ups", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Follow-ups" })).toHaveCount(0);
  await expect(listCard.getByLabel("Follow-up date (optional)")).toHaveCount(0);
  await expect(
    listCard.getByRole("button", { name: "Snooze", exact: true }),
  ).toHaveCount(0);
  await expect(
    listCard.getByRole("button", { name: "Reschedule", exact: true }),
  ).toHaveCount(0);
  await expect(
    listCard.getByRole("button", { name: "Complete", exact: true }),
  ).toHaveCount(0);

  await listCard.getByRole("button", { name: "Edit interaction" }).click();
  await listCard.getByLabel("Summary").fill("Edited interaction summary");
  await listCard.getByRole("button", { name: "Save changes" }).click();
  await expect(
    listCard
      .getByRole("paragraph")
      .filter({ hasText: /^Edited interaction summary$/ }),
  ).toBeVisible();

  const edited = (
    await (
      await request.get(
        `/api/people/${person.id}/interactions/${createdInteraction.id}`,
      )
    ).json()
  ).interaction as { summary: string; followUpOn: string | null };
  expect(edited.summary).toBe("Edited interaction summary");
  expect(edited.followUpOn).toBe("2026-12-01");

  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 393, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expect(page.locator(".people-view")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
  for (const width of [393, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const { violations } = await new AxeBuilder({ page })
      .include(".people-view")
      .analyze();
    expect(violations).toEqual([]);
  }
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
