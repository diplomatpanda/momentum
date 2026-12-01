import { expect, test } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test("an interrupted file download retries after restart with an unchanged feed", async ({
  page,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Uses an isolated browser workspace.");
  const body = Buffer.from("Exact bytes for the private offline file");
  const checksum = createHash("sha256").update(body).digest("hex");
  const epoch = randomUUID(),
    id = randomUUID(),
    item = randomUUID();
  let attempts = 0;
  await page.route("**/api/sync/bootstrap**", (route) =>
    route.fulfill({
      json: {
        epoch,
        snapshotSeq: "1",
        hasMore: false,
        records: [
          {
            kind: "attachment_manifest",
            id,
            version: 1,
            data: {
              id,
              contentItemId: item,
              checksumSha256: checksum,
              byteSize: body.length,
              detectedMediaType: "application/octet-stream",
            },
          },
        ],
      },
    }),
  );
  await page.route("**/api/sync/changes**", (route) =>
    route.fulfill({
      json: { epoch, nextCursor: epoch + ":1", hasMore: false, records: [] },
    }),
  );
  await page.route("**/api/library/" + item + "/attachments/" + id, (route) => {
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({ body, contentType: "application/octet-stream" });
  });
  await page.goto("/offline?view=device");
  await expect.poll(() => attempts).toBeGreaterThan(0);
  await page.reload();
  await expect
    .poll(async () =>
      page.evaluate(async (id) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const r = indexedDB.open("momentum-offline-workspace");
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        try {
          if (!db.objectStoreNames.contains("attachments")) return null;
          return await new Promise<string | null>((resolve, reject) => {
            const r = db
              .transaction("attachments")
              .objectStore("attachments")
              .get(id);
            r.onsuccess = () =>
              r.result?.blob
                ? r.result.blob.text().then(resolve, reject)
                : resolve(null);
            r.onerror = () => reject(r.error);
          });
        } finally {
          db.close();
        }
      }, id),
    )
    .toBe(body.toString());
});
