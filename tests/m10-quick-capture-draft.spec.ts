import { expect, test } from "@playwright/test";

test.describe("quick capture draft recovery", () => {
  test("keeps text and selection across a reload and clears after save", async ({
    page,
  }) => {
    await page.route("**/api/library", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            json: {
              item: {
                id: crypto.randomUUID(),
                body: draft,
                title: draft,
                userComment: null,
                kind: "Note",
                version: 1,
              },
            },
            status: 201,
          })
        : route.continue(),
    );
    await page.goto("/");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    const input = dialog.getByLabel("What did you find?");
    const draft = "Pack the amber lantern for the trail";
    await input.fill(draft);
    await input.evaluate((element) =>
      (element as HTMLTextAreaElement).setSelectionRange(9, 21),
    );
    await page.reload();
    const restored = page
      .getByRole("dialog", { name: "Quick capture" })
      .getByLabel("What did you find?");
    await expect(restored).toHaveValue(draft);
    await expect
      .poll(() =>
        restored.evaluate((element) => {
          const textarea = element as HTMLTextAreaElement;
          return [textarea.selectionStart, textarea.selectionEnd];
        }),
      )
      .toEqual([9, 21]);
    await page
      .getByRole("dialog", { name: "Quick capture" })
      .getByRole("button", {
        name: "Note",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Quick capture" }),
    ).toBeHidden();
    await page.reload();
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    await expect(
      page
        .getByRole("dialog", { name: "Quick capture" })
        .getByLabel("What did you find?"),
    ).toHaveValue("");
  });

  test("keeps ordinary standalone drafts separate from share drafts", async ({
    page,
  }) => {
    await page.goto("/capture");
    const input = page.getByLabel("What did you find?");
    await input.fill("ordinary standalone draft");
    await page.reload();
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "ordinary standalone draft",
    );
    await page.goto(
      "/share?title=Shared&text=Shared%20draft&url=https%3A%2F%2Fexample.test%2Fshared",
    );
    await expect(page.getByLabel("What did you find?")).toHaveValue("");
    await page.goto("/capture");
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "ordinary standalone draft",
    );
  });
});

test("a late save acknowledgement protects a newer draft across both capture surfaces", async ({
  context,
  page,
}) => {
  let received!: () => void;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    received = resolve;
  });
  const release = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let posts = 0;
  await page.route("**/api/library", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    received();
    await release;
    await route.fulfill({
      status: 201,
      json: {
        item: {
          id: crypto.randomUUID(),
          body: "First note",
          title: "First note",
          userComment: null,
          kind: "Note",
          version: 1,
        },
      },
    });
  });
  const standalone = await context.newPage();
  await standalone.goto("/capture");
  await page.goto("/");
  await page
    .getByRole("button", { name: "Capture", exact: true })
    .first()
    .click();
  const input = page.getByLabel("What did you find?");
  await input.fill("First note");
  await page.getByRole("button", { name: "Note", exact: true }).click();
  await pending;
  const newerInput = standalone.getByLabel("What did you find?");
  await newerInput.fill("Second unfinished note");
  finish();
  await expect(
    page.getByRole("link", { name: "Open saved item" }),
  ).toBeVisible();
  await expect(newerInput).toHaveValue("Second unfinished note");
  await page.goto("/capture");
  await expect(page.getByLabel("What did you find?")).toHaveValue(
    "Second unfinished note",
  );
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page.reload();
  await expect(input).toHaveValue("");
  expect(posts).toBe(1);
});

for (const [width, height, shortHeight] of [
  [320, 640, 335],
  [393, 844, 480],
]) {
  test(
    "quick capture actions stay reachable at doubled text on a " +
      width +
      "px phone",
    async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "phone", "Uses the touch profile.");
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("button", { name: "Capture", exact: true })
        .tap();
      const editor = page.getByRole("dialog");
      const input = editor.getByLabel("What did you find?");
      await expect(input).toBeFocused();
      await input.fill("https://example.test/trail");
      await page.setViewportSize({ width, height: shortHeight });
      await editor.evaluate((node) => {
        const sizes = [node, ...node.querySelectorAll<HTMLElement>("*")].map(
          (element) =>
            [element, parseFloat(getComputedStyle(element).fontSize)] as const,
        );
        for (const [element, size] of sizes)
          element.style.fontSize = size * 2 + "px";
      });
      await expect(editor.getByLabel("Context (optional)")).toBeVisible();
      await expect(
        editor.getByRole("button", { name: "Details", exact: true }),
      ).toHaveCount(0);
      const save = editor.getByRole("button", { name: "Note", exact: true });
      await expect
        .poll(() =>
          save.evaluate((node) => {
            const { x, y, width, height, bottom } =
              node.getBoundingClientRect();
            return (
              y >= 0 &&
              bottom <= innerHeight &&
              node.contains(
                document.elementFromPoint(x + width / 2, y + height / 2),
              )
            );
          }),
        )
        .toBe(true);
    },
  );
}
