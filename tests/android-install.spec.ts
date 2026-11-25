import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function expectNoOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

test.describe("Android install onboarding", () => {
  test("uses a deferred Chrome prompt only after an explicit tap on trusted HTTPS", async ({
    page,
    baseURL,
  }) => {
    const fixtureOrigin = "https://install-fixture.invalid";
    await page.addInitScript(() => {
      const worker = Object.assign(new EventTarget(), {
        controller: {
          postMessage(message: string, ports: MessagePort[]) {
            if (message === "momentum-offline-shell-ready") {
              ports[0].postMessage(true);
            }
          },
        },
        async register() {},
      });
      Object.defineProperty(navigator, "serviceWorker", { value: worker });
    });
    await page.route(`${fixtureOrigin}/**`, async (route) => {
      const { pathname, search } = new URL(route.request().url());
      const response = await route.fetch({
        url: new URL(pathname + search, baseURL).href,
      });
      await route.fulfill({ response });
    });
    await page.goto(fixtureOrigin);
    await page.getByText("Quick actions", { exact: true }).click();
    const setupLink = page.getByRole("link", { name: "Install on Android" });
    await expect(setupLink).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const event = new Event("beforeinstallprompt", { cancelable: true });
          Object.defineProperties(event, {
            prompt: {
              value: async () =>
                document.body.setAttribute(
                  "data-fixture-install-prompt",
                  "called",
                ),
            },
            userChoice: { value: Promise.resolve({ outcome: "accepted" }) },
          });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        }),
      )
      .toBe(true);
    await expect(page.locator("body")).not.toHaveAttribute(
      "data-fixture-install-prompt",
      "called",
    );
    await setupLink.click();
    const install = page.getByRole("button", {
      name: "Install app",
      exact: true,
    });
    await expect(install).toBeVisible();
    expect((await install.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await install.click();
    await expect(page.locator("body")).toHaveAttribute(
      "data-fixture-install-prompt",
      "called",
    );
    await expect(page.getByRole("status")).toContainText(
      "Chrome started installing Momentum",
    );
    await expect(page.getByRole("status")).not.toContainText(
      "open in installed mode",
    );
    await expect(install).toHaveCount(0);
  });

  test("captures a mock install event but keeps localhost state truthful", async ({
    page,
  }) => {
    await page.goto("/install");
    await page.evaluate(() => {
      const event = new Event("beforeinstallprompt", { cancelable: true });
      Object.defineProperties(event, {
        prompt: { value: async () => undefined },
        userChoice: {
          value: Promise.resolve({ outcome: "accepted", platform: "web" }),
        },
      });
      window.dispatchEvent(event);
    });

    await expect(
      page.getByRole("heading", { name: "Install Momentum", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("status")).toContainText(
      "Localhost is for development",
    );
    await expect(page.getByRole("button", { name: "Install app" })).toHaveCount(
      0,
    );
  });

  test("labels a Chrome installation result as pending launcher verification", async ({
    page,
  }) => {
    await page.goto("/install");
    await expect(page.getByRole("status")).toContainText(
      "Localhost is for development",
    );
    await expect(page.getByRole("status")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(page.getByRole("status")).toContainText(
      "Chrome started installing Momentum",
    );
    await expect(page.getByRole("status")).toContainText(
      "Check your Android launcher",
    );
  });

  test("labels standalone mode only when display-mode verifies it", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const originalMatchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query: string) => {
        if (query === "(display-mode: standalone)") {
          return {
            matches: true,
            media: query,
            onchange: null,
            addListener: () => undefined,
            removeListener: () => undefined,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            dispatchEvent: () => false,
          } as MediaQueryList;
        }
        return originalMatchMedia(query);
      };
    });
    await page.goto("/install");
    await expect(page.getByRole("status")).toContainText("installed mode");
    await expect(page.getByRole("button", { name: "Install app" })).toHaveCount(
      0,
    );
  });

  test("stays usable at narrow widths and passes axe", async ({ page }) => {
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/install");
      await expectNoOverflow(page);
      await expect(
        page.getByRole("heading", { name: "Install Momentum", level: 1 }),
      ).toBeVisible();
      const scan = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(scan.violations.map(({ id }) => id)).toEqual([]);
    }
  });
});
