import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

async function capture(page: Page) {
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  return page.getByRole("dialog", { name: "Quick capture" });
}

test("replays all six offline types once without touching a newer draft", async ({
  page,
  baseURL,
}) => {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !databaseUrl ||
      databaseUrl !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const marker = crypto.randomUUID();
  const link = `https://example.test/${marker}`;
  const title = (type: string) => `${type} ${marker}`;
  const sql = postgres(databaseUrl!, { max: 1 });
  const projectIds: string[] = [];
  let reconnected = false;
  await page.route("**/api/projects", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (!reconnected) return route.abort("internetdisconnected");
    const result = await route.fetch();
    if (result.ok()) {
      projectIds.push(route.request().postDataJSON().requestId as string);
      if (projectIds.length === 1) return route.abort("connectionreset");
    }
    await route.fulfill({ response: result });
  });

  try {
    await page.goto("/");
    await page.context().setOffline(true);
    for (const type of [
      "Task",
      "Note",
      "Review",
      "Project",
      "Quest",
      "Scratch",
    ]) {
      const dialog = await capture(page);
      await expect(dialog.getByLabel("What did you find?")).toBeEmpty();
      await dialog
        .getByLabel("What did you find?")
        .fill(type === "Note" ? link : title(type) + "\nDetail");
      await dialog.getByLabel("Context (optional)").fill("A little context");
      await dialog.getByRole("button", { name: type, exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByText("Queued on this device.", { exact: false }),
      ).toBeVisible();
    }
    expect(projectIds).toHaveLength(0);

    const newer = await capture(page);
    await newer.getByLabel("What did you find?").fill("A newer draft");
    await newer.getByLabel("Context (optional)").fill("Keep this context");
    reconnected = true;
    await page.context().setOffline(false);
    await expect.poll(() => projectIds.length).toBe(1);
    await expect(page.getByText("Saved quest", { exact: true })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      page.getByText("Saved project", { exact: true }),
    ).toBeVisible();
    await expect(newer.getByLabel("What did you find?")).toHaveValue(
      "A newer draft",
    );
    await expect(newer.getByLabel("Context (optional)")).toHaveValue(
      "Keep this context",
    );
    expect(projectIds).toEqual([projectIds[0], projectIds[0]]);
    await newer.getByRole("button", { name: "Cancel", exact: true }).click();
    for (const name of [
      "Open task",
      "Open saved item",
      "Open review item",
      "Open project",
      "Open quest",
      "Open Scratch",
    ])
      await expect(page.getByRole("link", { name, exact: true })).toBeVisible();

    const tasks =
      await sql`SELECT notes FROM quests WHERE title=${title("Task")}`;
    const projects =
      await sql`SELECT description FROM projects WHERE name=${title("Project")}`;
    const quests =
      await sql`SELECT notes FROM quest_groups WHERE title=${title("Quest")}`;
    const library =
      await sql`SELECT kind, user_comment FROM content_items WHERE body=${link} OR body=${title("Review") + "\nDetail"} ORDER BY kind`;
    const scratch =
      await sql`SELECT tags, kind, user_comment FROM content_items WHERE body=${title("Scratch") + "\nDetail"}`;
    expect(tasks).toEqual([{ notes: "Detail\n\nA little context" }]);
    expect(projects).toEqual([{ description: "Detail\n\nA little context" }]);
    expect(quests).toEqual([{ notes: "Detail\n\nA little context" }]);
    expect(library).toEqual([
      { kind: "Link", user_comment: "A little context" },
      { kind: "Review", user_comment: "A little context" },
    ]);
    expect(scratch).toEqual([
      { tags: ["scratch"], kind: "Note", user_comment: "A little context" },
    ]);
  } finally {
    await page.context().setOffline(false);
    await sql.end();
  }
});

test("restores a rejected queued workspace capture for editing", async ({
  page,
}) => {
  const writes: string[] = [];
  await page.route("**/api/quest-groups", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const { requestId, title } = route.request().postDataJSON() as {
      requestId: string;
      title: string;
    };
    writes.push(requestId);
    if (writes.length === 1) return route.abort("connectionreset");
    if (title === "Rejected quest")
      return route.fulfill({
        status: 400,
        json: { error: "Please edit the title." },
      });
    return route.fulfill({
      status: 201,
      json: { quest: { id: "326114b3-df18-4fb7-965e-829af91cff8a" } },
    });
  });
  await page.goto("/");
  let dialog = await capture(page);
  await dialog.getByLabel("What did you find?").fill("Rejected quest");
  await dialog.getByRole("button", { name: "Quest", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  dialog = await capture(page);
  await dialog.getByText("Captures that need attention (1)").click();
  await expect(dialog.getByText("Please edit the title.")).toBeVisible();
  await dialog.getByRole("button", { name: "Edit draft" }).click();
  await expect(dialog.getByLabel("What did you find?")).toHaveValue(
    "Rejected quest",
  );
  await dialog.getByLabel("What did you find?").fill("Recovered quest");
  await dialog.getByRole("button", { name: "Quest", exact: true }).click();
  await expect(page.getByRole("link", { name: "Open quest" })).toBeVisible();
  expect(writes).toHaveLength(3);
  expect(writes[0]).toBe(writes[1]);
  expect(writes[2]).not.toBe(writes[0]);
  dialog = await capture(page);
  await expect(
    dialog.getByText("Captures that need attention", { exact: false }),
  ).toHaveCount(0);
});
