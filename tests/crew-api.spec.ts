import { expect, test } from "@playwright/test";

test("Crew management APIs are retired", async ({ request }) => {
  for (const path of [
    "/api/crew",
    "/api/crew/assets",
    "/api/crew/00000000-0000-0000-0000-000000000000",
    "/api/crew/00000000-0000-0000-0000-000000000000/grants",
  ]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
  }
});
