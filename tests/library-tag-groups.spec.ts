import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

async function createNote(
  request: APIRequestContext,
  text: string,
  tags: string[] = [],
) {
  const response = await request.post("/api/library", {
    data: { requestId: crypto.randomUUID(), text, tags },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as { id: string; version: number };
}

test.beforeEach(({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Use the disposable Library database.",
  );
});

test("shows each note tag as a separate badge", async ({ page, request }) => {
  const title = "Tag badges " + crypto.randomUUID();
  await createNote(request, title, ["field notes", "weekly planning"]);
  await page.goto("/library?q=" + encodeURIComponent(title));

  const card = page.locator(".library-card").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
  await expect(
    card.getByRole("group", { name: "Tags", exact: true }).locator(".tag-chip"),
  ).toHaveText(["#field notes", "#weekly planning"]);
});

test("makes bare URLs clickable in Library card excerpts", async ({
  page,
  request,
}) => {
  const title = "Card link " + crypto.randomUUID();
  const url = "https://example.test/card-reference";
  const note = await createNote(request, `${title}\n\nRead ${url}.`);
  await page.goto("/library?q=" + encodeURIComponent(title));

  const card = page.locator(".library-card-row").filter({ hasText: title });
  await expect(
    card.getByRole("link", { name: title, exact: true }),
  ).toHaveAttribute("href", `/library/${note.id}`);
  const external = card.getByRole("link", { name: url, exact: true });
  await expect(external).toHaveAttribute("href", url);
  await page
    .context()
    .route(url, (route) =>
      route.fulfill({ contentType: "text/plain", body: "Linked reference" }),
    );
  const popup = page.waitForEvent("popup");
  await external.click();
  const linked = await popup;
  await expect(linked).toHaveURL(url);
  await expect(page).toHaveURL(/\/library\?q=/);
});

test("opens searchable tag groups with counts and keeps the filter in the URL", async ({
  page,
  request,
}) => {
  const group = crypto.randomUUID();
  const sharedTag = "group-" + group.slice(0, 8);
  const tagged = group + " tagged note";
  const other = group + " untagged note";
  const scratch = group + " scratch note";
  await Promise.all([
    createNote(request, tagged, [sharedTag, "subtype:reference"]),
    createNote(request, other, ["subtype:tool"]),
    createNote(request, scratch, [sharedTag, "scratch"]),
  ]);

  await page.goto("/library?q=" + group);
  await expect(page.getByText("2 saved items", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: scratch })).toHaveCount(0);
  const tagButton = page.getByRole("button", { name: "Tags", exact: true });
  const groups = page.getByRole("region", { name: "Tag groups" });
  await tagButton.click();
  const search = groups.getByRole("searchbox", { name: "Find a tag" });
  await expect(search).toBeFocused();
  await search.fill(sharedTag.slice(0, 9));
  await groups
    .getByRole("button", { name: sharedTag + " 1", exact: true })
    .click();
  await expect(tagButton).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`tag=${sharedTag}$`));
  await expect(page.getByRole("heading", { name: tagged })).toBeVisible();
  await expect(page.getByRole("heading", { name: other })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: tagged })).toBeVisible();
  await tagButton.click();
  await expect(
    groups.getByRole("button", { name: sharedTag + " 1", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(groups.getByText("subtype:reference")).toHaveCount(0);
  await groups.getByRole("button", { name: "Untagged 1", exact: true }).click();
  await expect(page).toHaveURL(/untagged=true$/);
  await expect(page.getByRole("heading", { name: other })).toBeVisible();
  await expect(page.getByRole("heading", { name: tagged })).toHaveCount(0);
  await tagButton.click();
  await groups.getByRole("button", { name: "All notes", exact: true }).click();
  await expect(page.getByRole("heading", { name: tagged })).toBeVisible();
  await expect(page.getByRole("heading", { name: other })).toBeVisible();
});

test("card delete confirms, archives, offers undo, and refreshes stale cards", async ({
  page,
  request,
}) => {
  const title = "Delete from Library " + crypto.randomUUID();
  const note = await createNote(request, title);
  await page.goto("/library?q=" + encodeURIComponent(title));
  const deleteButton = page.getByRole("button", {
    name: "Delete " + title,
    exact: true,
  });
  const dialog = page.getByRole("dialog", { name: "Delete note?" });
  await deleteButton.click();
  await expect(dialog.getByText(title, { exact: false })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(deleteButton).toBeFocused();

  await deleteButton.click();
  await dialog
    .getByRole("button", { name: "Move to Archive", exact: true })
    .click();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeFocused();
  await expect(deleteButton).toHaveCount(0);
  const archived = await request.get("/api/library/" + note.id);
  expect((await archived.json()).item.status).toBe("archived");

  await undo.click();
  await expect(deleteButton).toBeVisible();
  const active = await request.get("/api/library/" + note.id);
  const { item } = await active.json();
  expect(item.status).toBe("active");

  await deleteButton.click();
  const patch = await request.patch("/api/library/" + note.id, {
    data: { version: item.version, title, context: "Edited from another tab" },
  });
  expect(patch.ok()).toBeTruthy();
  await dialog
    .getByRole("button", { name: "Move to Archive", exact: true })
    .click();
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "changed",
  );
  await expect(deleteButton).toBeVisible();
  const latest = await request.get("/api/library/" + note.id);
  expect((await latest.json()).item.status).toBe("active");
});
