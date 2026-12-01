import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  const database = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !database ||
      database !== process.env.DATABASE_URL,
    "People view checks require the local workspace.",
  );
});

test("People view filters its local records without the removed Search modal", async ({
  page,
  request,
}) => {
  const suffix = crypto.randomUUID();
  const firstName = `M25 People view one ${suffix}`;
  const secondName = `M25 People view two ${suffix}`;
  const created = await Promise.all([
    request.post("/api/people", {
      data: { requestId: crypto.randomUUID(), displayName: firstName },
    }),
    request.post("/api/people", {
      data: { requestId: crypto.randomUUID(), displayName: secondName },
    }),
  ]);
  expect(created[0].status()).toBe(201);
  expect(created[1].status()).toBe(201);
  const first = (await created[0].json()).person as { id: string };
  const second = (await created[1].json()).person as { id: string };
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });

  try {
    await page.goto("/library?view=people");
    const people = page.getByRole("region", { name: "People" });
    await expect(people.getByRole("heading", { name: "People" })).toBeVisible();
    const search = people.getByRole("searchbox", { name: "Search people" });
    await search.fill(firstName);
    await expect(people.locator(`#person-${first.id}`)).toBeVisible();
    await expect(people.locator(`#person-${second.id}`)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Search", exact: true }),
    ).toHaveCount(0);
  } finally {
    try {
      await sql`DELETE FROM people WHERE id = ANY(${[first.id, second.id]}::uuid[])`;
    } finally {
      await sql.end();
    }
  }
});
