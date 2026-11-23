import { expect, test } from "@playwright/test";

test("attachment delivery is scoped to an existing library item", async ({
  request,
}) => {
  test.skip(
    !process.env.TEST_DATABASE_URL,
    "M24 route checks run against the disposable integration database.",
  );
  const response = await request.get(
    `/api/library/00000000-0000-4000-8000-000000000001/attachments/00000000-0000-4000-8000-000000000002`,
  );
  expect(response.status()).toBe(404);
});
