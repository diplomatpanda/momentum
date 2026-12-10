import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
import { exportSyntheticNoteRelationFixture } from "../scripts/m20-export.mjs";
import { restoreToDisposable } from "../scripts/m20-restore.mjs";
import { createDisposableDatabase } from "./disposable-database.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

test(
  "portable recovery opens the original quest, attachment, and accepted result",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 60_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "momentum-m20-ui-"));
    const bundleDirectory = join(root, "bundle");
    const assetRoot = join(root, "managed-assets");
    let database;
    let browser;
    let web;
    let webClosed;
    try {
      await exportSyntheticNoteRelationFixture(bundleDirectory, {
        grouping: true,
        media: true,
      });
      database = await createDisposableDatabase("momentum_m20_ui");
      const restore = () =>
        restoreToDisposable({
          sandbox: database.restoreSandbox,
          bundleDirectory,
          disposable: true,
          assetRoot,
        });
      assert.equal((await restore()).mode, "restored");
      assert.equal((await restore()).mode, "replay");

      const [quest] = await database.sql`
        SELECT id, source_item_id FROM quests WHERE title='Verify portable recovery'
      `;
      const [run] = await database.sql`
        SELECT id FROM agent_runs WHERE quest_id=${quest.id} AND review_state='accepted'
      `;
      const [media] = await database.sql`
        SELECT checksum_sha256 FROM content_item_attachments
        WHERE content_item_id=${quest.source_item_id} AND position=1
      `;
      const [artifact] = await database.sql`
        SELECT body, checksum FROM run_artifacts WHERE run_id=${run.id}
      `;
      assert.equal(sha256(artifact.body), artifact.checksum);

      const listener = createServer();
      listener.listen(0, "127.0.0.1");
      await once(listener, "listening");
      const port = String(listener.address().port);
      listener.close();
      await once(listener, "close");
      const base = "http://127.0.0.1:" + port;
      web = spawn(
        process.execPath,
        [
          "node_modules/next/dist/bin/next",
          "start",
          "--hostname",
          "127.0.0.1",
          "--port",
          port,
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: database.url,
            MOMENTUM_ASSET_ROOT: assetRoot,
          },
          stdio: "ignore",
        },
      );
      webClosed = once(web, "close");
      let ready = false;
      for (let count = 0; count < 100; count++) {
        if ((await fetch(base + "/ready").catch(() => null))?.ok) {
          ready = true;
          break;
        }
        assert.equal(web.exitCode, null, "Recovery test server exited.");
        await delay(100);
      }
      assert.ok(ready, "Recovery test server never became ready.");
      browser = await chromium.launch();
      for (const width of [393, 1440]) {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          acceptDownloads: true,
        });
        try {
          const questPath = "/quests/" + quest.id;
          const itemPath = "/library/" + quest.source_item_id;
          const runPath = "/runs/" + run.id;
          await page.goto(base + questPath);
          await expect(page.getByRole("heading", { level: 1 })).toContainText(
            "Verify portable recovery",
          );
          await page
            .getByRole("region", { name: "Library", exact: true })
            .locator(`a[href="${itemPath}"]`)
            .first()
            .click();
          await expect(page).toHaveURL(base + itemPath);
          await expect(
            page.getByRole("heading", { name: "Gallery" }),
          ).toBeVisible();
          await page.getByRole("button", { name: "Next gallery item" }).click();
          const downloaded = page.waitForEvent("download");
          await page.getByRole("link", { name: /Download.*HEIC/i }).click();
          const file = await downloaded;
          assert.equal(
            sha256(await readFile(await file.path())),
            media.checksum_sha256,
          );
          await file.delete();

          await page.goto(base + questPath);
          await page
            .locator("summary")
            .filter({ hasText: /^Run history$/ })
            .click();
          await page
            .getByRole("list", { name: "Run history" })
            .locator(`a[href="${runPath}"]`)
            .click();
          await expect(page).toHaveURL(base + runPath);
          await expect(
            page.getByText(/Accepted recovery draft based on/).first(),
          ).toBeVisible();
          await page
            .locator("summary")
            .filter({ hasText: "Technical details" })
            .click();
          await expect(
            page.getByText("Capabilities · Not recorded"),
          ).toBeVisible();
          const response = await page.request.get(base + "/api" + runPath);
          assert.equal(response.status(), 200);
          const payload = await response.json();
          assert.equal(payload.run.reviewState, "accepted");
          assert.equal(payload.artifact.checksum, artifact.checksum);
          assert.equal(sha256(payload.artifact.body), artifact.checksum);
        } finally {
          await page.close();
        }
      }
    } finally {
      try {
        if (browser) await browser.close();
        if (web) {
          web.kill();
          await webClosed;
        }
        if (database) await database.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  },
);
