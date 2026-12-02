import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

async function createItem(request: APIRequestContext, text: string) {
  const response = await request.post("/api/library", {
    data: { text, requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item;
}

test("tag edits survive reload, older drafts and a concurrent edit", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  const item = await createItem(request, "Tagged note " + randomUUID());
  const path = "/library/" + item.id;
  const other = await browser.newContext({ baseURL });
  const editorTags = page.getByLabel("Tags", { exact: true });
  async function addTag(value: string) {
    await editorTags.fill(value);
    await page.getByRole("button", { name: "Add tag", exact: true }).click();
  }
  try {
    await page.goto(path);
    await addTag(" Field    Notes ");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Remove tag field notes" }),
    ).toBeVisible();
    await addTag("FIELD NOTES");
    await expect(
      page.getByRole("button", { name: "Remove tag field notes" }),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    const saved = (await (await request.get("/api/library/" + item.id)).json())
      .item;
    expect(saved.tags).toEqual(["field notes"]);

    const oldBase = {
      title: saved.title,
      body: saved.body,
      context: saved.userComment ?? "",
      tags: saved.tags,
      reviewStage: saved.reviewStage ?? "",
      reviewPriority:
        saved.reviewPriority === null || saved.reviewPriority === undefined
          ? ""
          : String(saved.reviewPriority),
    };
    await page.evaluate(
      ({ id, version, base }) => {
        sessionStorage.setItem(
          "momentum:library-draft:" + id,
          JSON.stringify({
            version,
            base,
            fields: {
              ...base,
              title: "Title from older draft",
              body: "Body from older draft",
            },
          }),
        );
      },
      { id: item.id, version: saved.version, base: oldBase },
    );
    await page.reload();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
      "Title from older draft",
    );
    const desktop = await other.newPage();
    await desktop.goto(path);
    await desktop.getByLabel("Tags", { exact: true }).fill("desktop");
    await desktop.getByRole("button", { name: "Add tag", exact: true }).click();
    await expect(desktop.getByText("Saved", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("button", { name: "Reapply my edits" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Remove tag field notes", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Remove tag field notes", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await (await request.get("/api/library/" + item.id)).json()).item
            .tags,
      )
      .toEqual(["desktop"]);
    const scan = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(scan.violations.map(({ id }) => id)).toEqual([]);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.reload();
    await expect(
      page.getByRole("heading", {
        name: "Title from older draft",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator("#note-body")).toContainText(
      "Body from older draft",
    );
  } finally {
    await other.close();
    await request.delete("/api/library/" + item.id);
  }
});
