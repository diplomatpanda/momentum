import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import postgres from "postgres";

const execute = promisify(execFile);

test(
  "migration, readiness and saved content survive a web restart",
  { timeout: 90_000 },
  async () => {
    assert.ok(
      process.env.TEST_DATABASE_URL,
      "Set TEST_DATABASE_URL to a disposable PostgreSQL instance with database creation privileges.",
    );
    const adminUrl = new URL(process.env.TEST_DATABASE_URL);
    const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
    const dbName = "momentum_test_" + randomUUID().replaceAll("-", "");
    const url = new URL(adminUrl);
    url.pathname = "/" + dbName;
    const control = postgres(url.href, { max: 1, onnotice: () => {} });
    let created = false,
      child;
    async function stopWeb() {
      if (child && child.exitCode === null && child.signalCode === null) {
        const closed = once(child, "exit");
        child.kill();
        await closed;
      }
    }
    const listener = createServer();
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const port = String(listener.address().port);
    listener.close();
    await once(listener, "close");
    const base = "http://127.0.0.1:" + port;
    async function startWeb(connection) {
      child = spawn(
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
          env: { ...process.env, DATABASE_URL: connection },
          stdio: "ignore",
          windowsHide: true,
        },
      );
      for (let i = 0; i < 100; i++) {
        const response = await fetch(base + "/health").catch(() => null);
        if (response?.ok) return;
        assert.equal(child.exitCode, null, "Web process exited during startup");
        await delay(100);
      }
      assert.fail("Web did not start");
    }
    try {
      await admin.unsafe("CREATE DATABASE " + dbName);
      created = true;
      await startWeb(url.href);
      assert.equal((await fetch(base + "/ready")).status, 503);
      const migrate = () =>
        execute(process.execPath, ["scripts/migrate.mjs"], {
          env: { ...process.env, DATABASE_URL: url.href },
          windowsHide: true,
        });
      await Promise.all([migrate(), migrate()]);
      await migrate();
      assert.equal((await fetch(base + "/ready")).status, 200);
      const list = await (await fetch(base + "/api/library")).json();
      assert.deepEqual(list.items, []);
      const [ledger] =
        await control`DELETE FROM schema_migrations RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${ledger.id})`;
      const capture = await fetch(base + "/api/library", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({
          text: "A saved restart check",
          requestId: randomUUID(),
        }),
      });
      assert.equal(capture.status, 201);
      const { item } = await capture.json();
      await stopWeb();
      await startWeb(url.href);
      const reopened = await (
        await fetch(base + "/api/library/" + item.id)
      ).json();
      assert.equal(reopened.item.body, item.body);
      assert.equal(reopened.item.id, item.id);
      await stopWeb();
      const unavailable = new URL(url);
      unavailable.pathname = "/" + dbName + "_absent";
      await startWeb(unavailable.href);
      assert.equal((await fetch(base + "/ready")).status, 503);
      assert.equal((await fetch(base + "/api/library")).status, 503);
    } finally {
      await stopWeb();
      await control.end();
      if (created)
        await admin.unsafe("DROP DATABASE " + dbName + " WITH (FORCE)");
      await admin.end();
    }
  },
);
