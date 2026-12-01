import { expect, test } from "@playwright/test";
test("a due local digest collects once while another workspace screen is open", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("momentum:review-digest-schedule"))
      localStorage.setItem(
        "momentum:review-digest-schedule",
        JSON.stringify({ enabled: true, time: "00:00" }),
      );
  });
  const requests: unknown[] = [];
  await page.route("**/api/product-workflows/review-digest", (route) => {
    if (route.request().method() === "POST")
      requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { collected: true } });
  });
  await page.goto("/tasks");
  await page.bringToFront();
  const link = page.getByRole("link", { name: "Open today’s review digest" });
  await expect(link).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    status: "collected",
    payload: {
      schedule: { enabled: true, time: "00:00" },
      dueKey: expect.stringMatching(/T00:00$/),
    },
  });
  await page.reload();
  await expect(link).toBeVisible();
  expect(requests).toHaveLength(1);
  await page.evaluate(() => {
    localStorage.setItem(
      "momentum:review-digest-schedule",
      '{"enabled":false,"time":"00:00"}',
    );
    window.dispatchEvent(new Event("momentum:digest-schedule"));
  });
  await expect(link).toHaveCount(0);
});
