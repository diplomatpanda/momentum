import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { DEFAULT_QUEST_ASSIGNMENT_PROMPT } from "../lib/prompt-template";
import { isLocalTestTarget } from "./local-test-target";

const promptUrl = "/api/prompts/quest-assignment";

test("Crew opens Workshop and the responsive Prompts editor", async ({
  page,
}, testInfo) => {
  await page.goto("/crew");
  const tools = page.getByRole("navigation", { name: "Crew tools" });
  const workshop = tools.getByRole("button", { name: "Workshop" });
  await workshop.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Workshop" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(workshop).toBeFocused();

  await tools.getByRole("link", { name: "Prompts" }).click();
  await expect(page).toHaveURL(/\/prompts$/);
  await expect(
    page.getByRole("heading", { name: "Prompts", exact: true }),
  ).toBeVisible();
  const questEditor = page.getByRole("region", { name: "Quest assignment" });
  await expect(
    questEditor.getByRole("textbox", { name: "Prompt template" }),
  ).toBeVisible();
  await questEditor.getByText("Template variables", { exact: true }).click();
  await expect(
    questEditor.getByText("{{context}}", { exact: true }),
  ).toBeVisible();
  if (testInfo.project.name === "phone") {
    await page.setViewportSize({ width: 320, height: 740 });
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
  if (process.env.MOMENTUM_CAPTURE_SCREENSHOTS === "1") {
    await page.screenshot({ path: testInfo.outputPath("prompts.png") });
  }
});

test("prompt edits persist, handle stale drafts and restore the default", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "Use a disposable workspace to edit its shared prompt.",
  );
  const readPrompt = async () => {
    const response = await request.get(promptUrl);
    expect(response.ok()).toBeTruthy();
    return (await response.json()).prompt;
  };
  const initial = await readPrompt();
  const edited = "List the key outcomes for {{quest_title}}.\n\n{{context}}";
  const remote = "Prepare a brief draft.\n\n{{context}}";
  const draft = "Explain how to reach {{goal}}.\n\n{{context}}";
  try {
    await page.goto("/prompts");
    const editor = page.getByRole("region", { name: "Quest assignment" });
    const input = editor.getByRole("textbox", { name: "Prompt template" });
    const save = editor.getByRole("button", { name: "Save prompt" });
    const alert = editor.getByRole("alert");
    const status = editor.getByRole("status");
    await input.fill("Missing all variables.");
    await expect(save).toBeDisabled();
    await expect(alert).toContainText("{{context}}");
    await input.fill("{{context}} and {{invalid");
    await expect(save).toBeDisabled();
    await expect(alert).toContainText("malformed variable");
    await input.fill(edited);
    await save.click();
    await expect(status).toHaveText("Prompt saved.");
    await page.reload();
    await expect(input).toHaveValue(edited);

    await input.fill(draft);
    const patch = await request.patch(promptUrl, {
      data: { version: (await readPrompt()).version, body: remote },
    });
    expect(patch.ok()).toBeTruthy();
    await save.click();
    await expect(alert).toContainText("Your draft is still here");
    await expect(input).toHaveValue(draft);
    await expect(page.locator(".prompt-conflict pre")).toHaveText(remote);
    await page.getByRole("button", { name: "Keep editing my draft" }).click();
    await save.click();
    await expect(status).toHaveText("Prompt saved.");
    expect((await readPrompt()).body).toBe(draft);

    await editor.getByRole("button", { name: "Restore default" }).click();
    await expect(
      page.getByRole("heading", { name: "Restore the default prompt?" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Confirm restore" }).click();
    await expect(status).toHaveText("Default prompt restored.");
    await expect(input).toHaveValue(DEFAULT_QUEST_ASSIGNMENT_PROMPT);
    expect((await readPrompt()).body).toBe(DEFAULT_QUEST_ASSIGNMENT_PROMPT);
  } finally {
    const current = await readPrompt();
    if (current.body !== initial.body) {
      const restored = await request.patch(promptUrl, {
        data: { version: current.version, body: initial.body },
      });
      expect(restored.ok()).toBeTruthy();
    }
  }
});
