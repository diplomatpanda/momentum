import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

function grants(scoutId: string, requested: boolean, version: number) {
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
      requested:
        (version >= 2 && capabilityId === "read_library") ||
        (requested && capabilityId === "write_draft"),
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

test("Crew permissions reload after a stale grant and can be retried", async ({
  page,
  request,
}) => {
  const { agents } = await (await request.get("/api/crew")).json();
  const scoutId = agents.find(
    ({ templateId }: { templateId: string }) => templateId === "scout",
  ).id as string;
  let requested = false;
  let version = 1;
  let conflict = true;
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
      expect(payload.version).toBe(version);
      requested = payload.enabled === true;
      version += 1;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(grants(scoutId, requested, version)),
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/crew/${scoutId}`);
  await page.getByText("Runner and permissions", { exact: true }).click();
  await page.getByText("Permissions", { exact: true }).click();
  const requestDraft = page.getByRole("checkbox", { name: "write draft" });
  await expect(requestDraft).toBeVisible();
  await requestDraft.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Companion changed." }),
  ).toBeVisible();
  await requestDraft.click();
  await expect(requestDraft).toBeChecked();
  await expect(page.getByText("write draft", { exact: true })).toBeVisible();
  const scan = await new AxeBuilder({ page })
    .include("details")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(scan.violations.map(({ id }) => id)).toEqual([]);

  await page.reload();
  await page.getByText("Runner and permissions", { exact: true }).click();
  await page.getByText("Permissions", { exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "write draft" }),
  ).toBeChecked();
});
