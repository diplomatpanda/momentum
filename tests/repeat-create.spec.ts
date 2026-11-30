import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("repeat task creation keeps the parent and creates a distinct record for identical input", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
  const suffix = crypto.randomUUID();
  const projectName = `Repeat project ${suffix}`;
  const created = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name: projectName },
  });
  expect(created.status()).toBe(201);
  const { project } = await created.json();
  await page.goto("/tasks");
  const opener = page.getByRole("button", { name: "Create item", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Create item" });
  const title = dialog.getByRole("textbox", {
    name: "Task title",
    exact: true,
  });
  const parent = dialog.getByRole("combobox", {
    name: "Parent project or quest",
  });
  const multiple = dialog.getByRole("checkbox", { name: "Create multiple" });
  const team = `project:${project.id}`;
  await dialog.getByRole("searchbox", { name: "Find a parent" }).fill(suffix);
  await parent.selectOption(team);
  await expect(multiple).not.toBeChecked();
  await multiple.check();

  const records: string[] = [];
  const requests: string[] = [];
  for (let index = 0; index < 2; index += 1) {
    await title.fill(`Repeated ${suffix}`);
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/tasks" &&
        response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Create task" }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    requests.push(response.request().postDataJSON().requestId);
    const { task } = await response.json();
    expect(task.projectId).toBe(project.id);
    records.push(task.id);
    await expect(dialog).toBeVisible();
    await expect(title).toHaveValue("");
    await expect(title).toBeFocused();
    await expect(parent).toHaveValue(team);
    await expect(
      dialog.getByRole("link", { name: "Open task" }),
    ).toHaveAttribute("href", `/tasks/${task.id}`);
  }
  expect(new Set(records).size).toBe(2);
  expect(new Set(requests).size).toBe(2);

  const retryRequests: string[] = [];
  let committedId: string | undefined;
  await page.route("**/api/tasks", async (route) => {
    retryRequests.push(route.request().postDataJSON().requestId);
    if (retryRequests.length === 1) {
      const result = await route.fetch();
      expect(result.status()).toBe(201);
      committedId = (await result.json()).task.id;
      await route.abort("failed");
    } else {
      await route.continue();
    }
  });
  await title.fill(`Interrupted response ${suffix}`);
  const submit = dialog.getByRole("button", { name: "Create task" });
  await submit.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(title).toHaveValue(`Interrupted response ${suffix}`);
  const replay = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/tasks" &&
      response.request().method() === "POST",
  );
  await submit.click();
  const result = await replay;
  expect(result.status()).toBe(200);
  expect((await result.json()).task.id).toBe(committedId);
  expect(retryRequests).toHaveLength(2);
  expect(retryRequests[0]).toBe(retryRequests[1]);
  await expect(title).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(multiple).not.toBeChecked();
});
