import { expect, test } from "@playwright/test";

test("retired workspace pages return 404", async ({ request }) => {
  for (const path of [
    "/activity",
    "/getting-started",
    "/handoff",
    "/work-session",
    "/weekly-closeout",
    "/runs",
    "/runs?lane=review",
    "/runs?lane=history",
  ]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});

test("Crew management routes are retired", async ({ request }) => {
  for (const path of [
    "/api/crew",
    "/api/crew/assets",
    "/api/crew/generalist/grants",
  ]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});

test("retired pages are absent from offline navigation", async ({
  request,
}) => {
  const response = await request.get("/service-worker.js");
  expect(response.ok()).toBeTruthy();

  const worker = await response.text();
  const routeList = worker.match(
    /const WORKSPACE_ROUTES = new Set\(\[([\s\S]*?)\]\);/,
  )?.[1];
  expect(routeList).toBeTruthy();
  for (const route of [
    "activity",
    "getting-started",
    "handoff",
    "work-session",
    "weekly-closeout",
    "runs",
    "crew",
  ]) {
    expect(routeList).not.toContain(`"${route}"`);
  }
});
