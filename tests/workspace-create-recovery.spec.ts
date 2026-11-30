import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("weekly reads consume an unchanged ETag without a response body", async ({
  page,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Requires the local workspace server");
  const first = await page.request.get(
    `${baseURL}/api/weekly-shortlist?week=current`,
  );
  expect(first.ok()).toBeTruthy();
  const etag = first.headers().etag;
  expect(etag.startsWith('W/\"')).toBe(true);
  const second = await page.request.get(
    `${baseURL}/api/weekly-shortlist?week=current`,
    { headers: { "if-none-match": etag } },
  );
  expect(second.status()).toBe(304);
  expect(await second.body()).toHaveLength(0);
});
