import { expect, test } from "@playwright/test";

test("Crew management pages redirect to Tasks", async ({ request }) => {
  for (const path of [
    "/crew",
    "/crew/new",
    "/crew/00000000-0000-0000-0000-000000000000",
  ]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(307);
    expect(response.headers().location, path).toBe("/tasks");
  }
});
