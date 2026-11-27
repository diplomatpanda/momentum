import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "People search UI checks require one local disposable database.",
  );
});

function id() {
  return crypto.randomUUID();
}

test("one Escape closes a populated search and returns focus", async ({
  page,
}) => {
  await page.goto("/");
  const opener = page.getByRole("button", { name: "More", exact: true });
  const dialog = page.getByRole("dialog", { name: "Search" });
  await opener.click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await dialog
    .getByPlaceholder("Search Library, tasks, projects, quests…")
    .fill("draft");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  await opener.click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await dialog.getByRole("button", { name: "People", exact: true }).click();
  const peopleInput = dialog.getByPlaceholder("Search selected People…");
  await peopleInput.fill("draft");
  await peopleInput.dispatchEvent("compositionstart", { bubbles: true });
  await dialog.dispatchEvent("cancel", { cancelable: true });
  await expect(dialog).toBeVisible();
  await peopleInput.dispatchEvent("compositionend", { bubbles: true });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("keeps People opt-in, bounded, stale-safe, and keyboard reachable", async ({
  page,
  request,
}) => {
  const suffix = id();
  const firstName = `M25 UI People One ${suffix}`;
  const secondName = `M25 UI People Two ${suffix}`;
  const email = `${suffix}@example.test`;
  const created = await Promise.all([
    request.post("/api/people", {
      data: {
        requestId: id(),
        displayName: firstName,
        organization: "M25 fixture organization",
        contactChannels: [{ kind: "email", value: email }],
      },
    }),
    request.post("/api/people", {
      data: { requestId: id(), displayName: secondName },
    }),
  ]);
  expect(created[0].status()).toBe(201);
  expect(created[1].status()).toBe(201);
  const first = (await created[0].json()).person as { id: string };
  const second = (await created[1].json()).person as { id: string };

  await page.goto("/");
  const optionsRequests: string[] = [];
  const peopleSearchRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/people/options"))
      optionsRequests.push(request.url());
    if (request.url().includes("/api/search/people"))
      peopleSearchRequests.push(request.url());
  });

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(
    dialog.getByPlaceholder("Search Library, tasks, projects, quests…"),
  ).toBeVisible();
  expect(optionsRequests).toHaveLength(0);

  const peopleScope = dialog.getByRole("button", {
    name: "People",
    exact: true,
  });
  await peopleScope.focus();
  const optionsResponse = page.waitForResponse("**/api/people/options");
  await page.keyboard.press("Enter");
  await expect(peopleScope).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByText(firstName, { exact: true })).toBeVisible();
  expect(optionsRequests).toHaveLength(1);
  const optionsPayload = await (await optionsResponse).json();
  expect(optionsPayload.people).toEqual(
    expect.arrayContaining([
      { id: first.id, displayName: firstName },
      { id: second.id, displayName: secondName },
    ]),
  );
  expect(JSON.stringify(optionsPayload)).not.toContain(email);

  const peopleInput = dialog.getByPlaceholder("Search selected People…");
  await expect(peopleInput).toBeFocused();
  const workspaceScope = dialog.getByRole("button", {
    name: "Workspace",
    exact: true,
  });
  const workspaceInput = dialog.getByPlaceholder(
    "Search Library, tasks, projects, quests…",
  );
  await workspaceScope.focus();
  await page.keyboard.press("Enter");
  await expect(workspaceInput).toBeFocused();
  const secondOptionsResponse = page.waitForResponse("**/api/people/options");
  await peopleScope.focus();
  await page.keyboard.press("Enter");
  await expect(peopleInput).toBeFocused();
  await secondOptionsResponse;
  expect(optionsRequests).toHaveLength(2);

  const firstCheckbox = dialog.getByRole("checkbox", { name: firstName });
  const secondCheckbox = dialog.getByRole("checkbox", { name: secondName });
  expect(await firstCheckbox.isChecked()).toBe(false);
  await firstCheckbox.focus();
  await page.keyboard.press("Space");
  await secondCheckbox.check();
  await expect(firstCheckbox).toBeChecked();
  await expect(secondCheckbox).toBeChecked();

  const submit = dialog.getByRole("button", {
    name: "Search selected People",
    exact: true,
  });
  await peopleInput.fill(firstName.slice(0, 18));
  expect(peopleSearchRequests).toHaveLength(0);
  const firstSearchRequest = page.waitForRequest("**/api/search/people");
  await peopleInput.press("Enter");
  await expect(submit).toBeEnabled();
  await expect(
    dialog.getByRole("link", { name: new RegExp(firstName) }),
  ).toBeVisible();
  expect(peopleSearchRequests).toHaveLength(1);
  const submitted = JSON.parse(
    (await firstSearchRequest).postData() ?? "{}",
  ) as { personIds: string[]; includeContacts: boolean };
  expect(submitted.personIds).toEqual([first.id, second.id]);
  expect(submitted.includeContacts).toBe(false);
  await expect(
    dialog.getByRole("link", { name: new RegExp(firstName) }),
  ).toBeVisible();
  await expect(dialog).not.toContainText(email);

  await peopleInput.fill(email);
  await expect(
    dialog.getByRole("link", { name: new RegExp(firstName) }),
  ).toHaveCount(0);
  const includeContacts = dialog.getByLabel(
    "Include contact details in this search",
  );
  await includeContacts.check();
  let releaseDelayedSearch!: () => void;
  const delayedSearch = new Promise<void>((resolve) => {
    releaseDelayedSearch = resolve;
  });
  await page.route("**/api/search/people", async (route) => {
    const body = route.request().postDataJSON() as {
      includeContacts?: boolean;
    };
    if (!body.includeContacts) return route.continue();
    await delayedSearch;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        people: [
          {
            id: first.id,
            displayName: firstName,
            organization: "M25 fixture organization",
            contactChannels: [{ kind: "email", value: email }],
          },
        ],
      }),
    });
  });
  const delayedRequest = page.waitForRequest("**/api/search/people");
  await submit.click();
  await delayedRequest;
  await expect(
    dialog.getByText("Searching People…", { exact: true }),
  ).toBeVisible();
  const delayedResponse = page.waitForResponse("**/api/search/people");
  await includeContacts.uncheck();
  releaseDelayedSearch();
  await delayedResponse;
  await expect(dialog).not.toContainText(email);
  await expect(
    dialog.getByRole("link", { name: new RegExp(firstName) }),
  ).toHaveCount(0);
  await page.unroute("**/api/search/people");
  await includeContacts.check();
  await submit.click();
  const contactResult = dialog.getByRole("link", {
    name: new RegExp(firstName),
  });
  await expect(contactResult).toContainText(email);

  const result = dialog.getByRole("link", { name: new RegExp(firstName) });
  await result.click();
  await expect(page).toHaveURL(
    new RegExp(`/library\\?view=people&person=${first.id}`),
  );
  await expect(page.locator(`#person-${first.id}`)).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
