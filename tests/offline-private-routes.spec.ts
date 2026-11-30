import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("cold private links preserve the destination and presentation never falls into the owner workspace", async ({
  page,
  context,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Uses the installed local service worker.",
  );
  await page.goto("/offline");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => resolve(),
          { once: true },
        ),
      );
  });
  await context.setOffline(true);
  const destination = "/library/00000000-0000-4000-8000-000000000001";
  await page.goto(destination);
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/offline" &&
      url.searchParams.get("returnTo") === destination,
  );
  for (const path of ["/presentation", "/api/sync/bootstrap"]) {
    const publicPage = await context.newPage();
    const response = await publicPage.goto(path).catch(() => null);
    expect(response?.ok() ?? false).toBe(false);
    expect(new URL(publicPage.url()).pathname).not.toBe("/offline");
    await publicPage.close();
  }
});
