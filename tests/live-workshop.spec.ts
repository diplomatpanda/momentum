import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const scoutId = "00000000-0000-4000-8000-000000000001";

function grants(requested: boolean, version: number) {
  return {
    agent: { id: scoutId, version },
    requested: requested ? ["write_draft"] : [],
    scoped: ["read_library", "write_draft"],
    effective: requested ? ["write_draft"] : [],
    grants: [
      "web_research",
      "read_library",
      "write_draft",
      "code_workspace",
      "browser",
      "external_action",
    ].map((capabilityId) => ({
      capabilityId,
      requested: requested && capabilityId === "write_draft",
      effective: requested && capabilityId === "write_draft",
      available:
        capabilityId === "read_library" || capabilityId === "write_draft",
      reason:
        capabilityId === "external_action"
          ? "Requires approval for every proposed external action."
          : capabilityId === "write_draft" && requested
            ? "Available for the M3 simulation."
            : capabilityId === "write_draft"
              ? "Not requested for this companion."
              : "Unavailable in the M3 simulation; no connector is connected.",
      approvalRequired: capabilityId === "external_action",
    })),
  };
}

test("global Workshop selects an enabled companion and retries stale grants", async ({
  page,
}) => {
  let requested = false;
  let version = 1;
  let conflict = true;
  await page.route("**/api/crew", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        agents: [{ id: scoutId, name: "Scout", enabled: true }],
      }),
    }),
  );
  await page.route(`**/api/crew/${scoutId}/grants`, async (route) => {
    if (route.request().method() === "PATCH") {
      const payload = route.request().postDataJSON();
      expect(Object.keys(payload).sort()).toEqual([
        "capabilityId",
        "enabled",
        "version",
      ]);
      if (conflict) {
        conflict = false;
        version = 2;
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: "Companion changed.", version }),
        });
        return;
      }
      requested = payload.enabled === true;
      version += 1;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(grants(requested, version)),
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("group", { name: "More destinations" })
    .getByRole("button", { name: "Workshop" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Workshop" });
  await expect(dialog.getByRole("button", { name: /Scout/ })).toBeVisible();
  await dialog.getByRole("button", { name: /Scout/ }).click();
  const requestDraft = dialog.getByRole("checkbox", {
    name: "Request Ink & Quill",
  });
  await expect(requestDraft).toBeVisible();
  await requestDraft.click();
  await expect(dialog.getByRole("alert")).toContainText("changed elsewhere");
  await requestDraft.click();
  await expect(requestDraft).toBeChecked();
  await expect(
    dialog.getByText("Available for simulation", { exact: true }),
  ).toBeVisible();
  const scan = await new AxeBuilder({ page })
    .include("dialog")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(scan.violations.map(({ id }) => id)).toEqual([]);

  await page.reload();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("group", { name: "More destinations" })
    .getByRole("button", { name: "Workshop" })
    .click();
  const afterReload = page.getByRole("dialog", { name: "Workshop" });
  await afterReload.getByRole("button", { name: /Scout/ }).click();
  await expect(
    afterReload.getByRole("checkbox", { name: "Request Ink & Quill" }),
  ).toBeChecked();
});
