import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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
      await control`CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
      for (const migration of [
        "0001_content_items",
        "0002_content_item_originals",
      ]) {
        await control.unsafe(
          await readFile("migrations/" + migration + ".sql", "utf8"),
        );
        await control`INSERT INTO schema_migrations (id) VALUES (${migration})`;
      }
      const legacyActiveId = randomUUID();
      const legacyArchivedId = randomUUID();
      const legacyRequestId = randomUUID();
      const legacyArchivedRequestId = randomUUID();
      await control`
        INSERT INTO content_items
          (id, request_id, kind, title, body, original_url, user_comment, status,
           captured_at, archived_at, created_at, updated_at, version)
        VALUES
          (${legacyActiveId}, ${legacyRequestId}, 'Note', 'Legacy note', 'Legacy body', NULL, NULL, 'active',
           now(), NULL, now(), now(), 1),
          (${legacyArchivedId}, ${legacyArchivedRequestId}, 'Link', 'Legacy link', 'https://legacy.example/item', 'https://legacy.example/item', NULL, 'archived',
           now(), now(), now(), now(), 2)
      `;
      await control`UPDATE content_items SET title='Edited legacy note', original_body='Legacy body', body='Edited legacy body', version=2 WHERE id=${legacyActiveId}`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      const migrate = () =>
        execute(process.execPath, ["scripts/migrate.mjs"], {
          env: { ...process.env, DATABASE_URL: url.href },
          windowsHide: true,
        });
      await Promise.all([migrate(), migrate()]);
      await migrate();
      assert.equal((await fetch(base + "/ready")).status, 200);
      const activeList = await (await fetch(base + "/api/library")).json();
      const upgradedItem = activeList.items.find(
        ({ id }) => id === legacyActiveId,
      );
      assert.equal(upgradedItem.body, "Edited legacy body");
      assert.equal(upgradedItem.originalBody, "Legacy body");
      assert.equal(upgradedItem.version, 2);
      assert.deepEqual(upgradedItem.tags, []);
      const archivedList = await (
        await fetch(base + "/api/library?status=archived")
      ).json();
      assert.ok(archivedList.items.some(({ id }) => id === legacyArchivedId));
      assert.deepEqual(
        archivedList.items.find(({ id }) => id === legacyArchivedId).tags,
        [],
      );
      const ledgers = await control`DELETE FROM schema_migrations RETURNING id`;
      assert.deepEqual(
        ledgers.map(({ id }) => id).sort(),
        [
          "0001_content_items",
          "0002_content_item_originals",
          "0003_content_item_tags",
          "0004_workspace",
          "0005_workspace_library",
          "0006_project_checkpoints",
        ].sort(),
      );
      assert.equal((await fetch(base + "/ready")).status, 503);
      for (const { id } of ledgers)
        await control`INSERT INTO schema_migrations (id) VALUES (${id})`;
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
      const tagged = await fetch(base + "/api/library/" + item.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({
          version: item.version,
          title: item.title,
          context: null,
          tags: ["restart test"],
        }),
      });
      assert.equal(tagged.status, 200);
      async function create(path, fields) {
        const response = await fetch(base + path, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({ ...fields, requestId: randomUUID() }),
        });
        assert.equal(response.status, 201);
        return response.json();
      }
      const { project } = await create("/api/projects", {
        name: "Restart check project",
      });
      const { quest } = await create("/api/quests", {
        title: "Restart check quest",
        projectId: project.id,
        estimateMinutes: 15,
      });
      const { milestone } = await create(
        `/api/projects/${project.id}/milestones`,
        {
          title: "First milestone",
        },
      );
      const milestonePath = `/api/projects/${project.id}/milestones/${milestone.id}`;
      async function saveMilestone(fields) {
        const response = await fetch(base + milestonePath, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify(fields),
        });
        assert.equal(response.status, 200);
        return (await response.json()).milestone;
      }
      const completed = await saveMilestone({
        version: milestone.version,
        completed: true,
      });
      const renamed = await saveMilestone({
        version: completed.version,
        title: "Renamed milestone",
      });
      assert.equal(renamed.completedAt, completed.completedAt);
      await stopWeb();
      await startWeb(url.href);
      const reopened = await (
        await fetch(base + "/api/library/" + item.id)
      ).json();
      assert.equal(reopened.item.body, item.body);
      assert.equal(reopened.item.id, item.id);
      assert.deepEqual(reopened.item.tags, ["restart test"]);
      const projectView = await (
        await fetch(base + `/api/projects/${project.id}`)
      ).json();
      assert.equal(projectView.project.name, project.name);
      assert.deepEqual(
        projectView.quests.map(({ id }) => id),
        [quest.id],
      );
      assert.deepEqual(
        projectView.milestones.map(({ id }) => id),
        [milestone.id],
      );
      assert.equal(projectView.milestones[0].title, "Renamed milestone");
      assert.ok(
        projectView.events.some(({ type }) => type === "quest_created"),
      );
      await stopWeb();
      const unavailable = new URL(url);
      unavailable.pathname = "/" + dbName + "_absent";
      await startWeb(unavailable.href);
      assert.equal((await fetch(base + "/ready")).status, 503);
      assert.equal((await fetch(base + "/api/library")).status, 503);
      const offline = await fetch(base + "/api/search?q=home%20lab");
      assert.equal(offline.status, 200);
      const results = await offline.json();
      assert.equal(results.libraryUnavailable, true);
      assert.deepEqual(results.library, []);
      assert.equal(results.workspaceUnavailable, true);
      assert.deepEqual(results.projects, []);
      assert.deepEqual(results.quests, []);
    } finally {
      await stopWeb();
      await control.end();
      if (created)
        await admin.unsafe("DROP DATABASE " + dbName + " WITH (FORCE)");
      await admin.end();
    }
  },
);
