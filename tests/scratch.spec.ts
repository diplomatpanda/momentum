import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("lists Scratch captures and existing tagged items using their Library records", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );

  const suffix = crypto.randomUUID().slice(0, 8);
  const noteText = `Existing note ${suffix}`;
  const noteInput = { text: noteText, requestId: crypto.randomUUID() };
  const noteResponse = await request.post("/api/library", { data: noteInput });
  expect(noteResponse.status()).toBe(201);
  const { item: note } = await noteResponse.json();
  const wrongDestination = await request.post("/api/library", {
    data: { ...noteInput, kind: "Scratch" },
  });
  expect(wrongDestination.status()).toBe(409);

  await page.goto("/scratch");
  const scratch = page.getByRole("region", { name: "Scratch items" });
  const existing = scratch.getByRole("link", { name: noteText, exact: true });
  await expect(existing).toHaveCount(0);
  const tagged = await request.patch(`/api/library/${note.id}`, {
    data: {
      version: note.version,
      title: noteText,
      context: null,
      tags: ["Scratch"],
    },
  });
  expect(tagged.ok()).toBe(true);
  await page.reload();
  await expect(existing).toHaveAttribute("href", `/library/${note.id}`);

  const captureTitle = `Scratch thought ${suffix}`;
  const captureText = `${captureTitle}\nKeep the exact second line.`;
  const context = "A little context for later.";
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await dialog.getByLabel("Text or URL").fill(captureText);
  await dialog.getByLabel("Context (optional)").fill(context);
  const pending = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      new URL(candidate.url()).pathname === "/api/library",
  );
  await dialog.getByRole("radio", { name: "Scratch", exact: true }).check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const saved = await pending;
  expect(saved.status()).toBe(201);
  const { item } = await saved.json();
  expect(item).toMatchObject({
    kind: "Note",
    tags: ["scratch"],
    body: captureText,
  });
  const retry = await request.post("/api/library", {
    data: saved.request().postDataJSON(),
  });
  expect(retry.status()).toBe(200);
  expect((await retry.json()).item.id).toBe(item.id);

  const receipt = page.getByRole("link", { name: "Open Scratch", exact: true });
  await expect(receipt).toHaveAttribute("href", `/scratch#scratch-${item.id}`);
  const entry = scratch.getByRole("listitem").filter({ hasText: captureTitle });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(context);
  await expect(entry.getByRole("link")).toHaveAttribute(
    "href",
    `/library/${item.id}`,
  );
  const ordered = await scratch.getByRole("listitem").allTextContents();
  expect(ordered.findIndex((line) => line.includes(captureTitle))).toBeLessThan(
    ordered.findIndex((line) => line.includes(noteText)),
  );

  if (process.env.MOMENTUM_CAPTURE_SCREENSHOTS === "1")
    await page.screenshot({ path: test.info().outputPath("scratch.png") });
  await page.setViewportSize({ width: 320, height: 720 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations.map(({ id }) => id)).toEqual([]);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(entry).toHaveCount(0);
  const archive = await request.get(`/api/library/${item.id}`);
  expect((await archive.json()).item.status).toBe("archived");
  await page.reload();
  await expect(entry).toHaveCount(0);
  await expect(existing).toBeVisible();
});
