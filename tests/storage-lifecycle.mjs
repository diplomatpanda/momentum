import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createDisposableDatabase } from "./disposable-database.mjs";

const execute = promisify(execFile);

test("quest membership survives task project moves and enforces owner and milestone boundaries", async () => {
  const { sql, close } = await createDisposableDatabase(
    "momentum_grouping_fks",
  );
  try {
    const [
      source,
      destination,
      parent,
      child,
      linked,
      standalone,
      milestone,
      group,
    ] = Array.from({ length: 8 }, () => randomUUID());
    await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
      VALUES(${source},${randomUUID()},'Grouping source','active',now(),now()),
        (${destination},${randomUUID()},'Grouping destination','active',now(),now())`;
    await sql`INSERT INTO quests(id,request_id,project_id,title,created_at,updated_at)
      VALUES(${parent},${randomUUID()},${source},'Parent',now(),now()),
        (${child},${randomUUID()},${source},'Child',now(),now()),
        (${linked},${randomUUID()},${source},'Milestone quest',now(),now()),
        (${standalone},${randomUUID()},${null},'Standalone',now(),now())`;
    await sql`INSERT INTO project_milestones(id,request_id,project_id,title,position)
      VALUES(${milestone},${randomUUID()},${source},'Release milestone',0)`;
    await sql`UPDATE quests SET parent_quest_id=${parent} WHERE id=${child}`;
    await sql`UPDATE quests SET milestone_id=${milestone} WHERE id=${linked}`;

    await sql`INSERT INTO quest_groups(id, request_id, project_id, title, created_at, updated_at)
      VALUES(${group}, ${randomUUID()}, ${source}, 'Shared quest', now(), now())`;
    await sql`UPDATE quests SET quest_group_id=${group} WHERE id IN (${parent}, ${child})`;
    for (const id of [child, parent]) {
      await sql`UPDATE quests SET project_id=${destination} WHERE id=${id}`;
    }
    await assert.rejects(
      sql`UPDATE quests SET owner_key='synthetic-other', quest_group_id=${group}
        WHERE id=${standalone}`,
      { code: "23503", constraint_name: "quests_group_owner_fk" },
    );
    await assert.rejects(
      sql`UPDATE quests SET project_id=${destination} WHERE id=${linked}`,
      { code: "23503", constraint_name: "quests_milestone_same_project_fk" },
    );
    await assert.rejects(
      sql`UPDATE quests SET project_id=NULL WHERE id=${linked}`,
      { code: "23514", constraint_name: "quests_milestone_requires_project" },
    );
    const [moved] = await sql`UPDATE quests SET project_id=${destination}
      WHERE id=${standalone} RETURNING project_id`;
    assert.equal(moved.project_id, destination);
    const [unchanged] =
      await sql`SELECT project_id,parent_quest_id,quest_group_id FROM quests WHERE id=${child}`;
    assert.deepEqual(
      { ...unchanged },
      {
        project_id: destination,
        parent_quest_id: parent,
        quest_group_id: group,
      },
    );
  } finally {
    await close();
  }
});

test("the standalone build includes the worker's PostgreSQL runtime", () => {
  const server = new URL("../.next/standalone/server.js", import.meta.url);
  assert.ok(existsSync(server), "Run npm run build before test:storage.");
  const requireFromRuntime = createRequire(server);
  const driver = new URL("./node_modules/postgres/cjs/src/index.js", server);
  assert.equal(requireFromRuntime.resolve("postgres"), fileURLToPath(driver));
  assert.equal(typeof requireFromRuntime("postgres"), "function");
});

test(
  "migration, readiness and saved content survive a web restart",
  { timeout: 90_000 },
  async () => {
    assert.ok(
      process.env.TEST_DATABASE_URL,
      "Set TEST_DATABASE_URL to a disposable PostgreSQL instance with database creation privileges.",
    );
    const database = await createDisposableDatabase("momentum_test", {
      migrate: false,
      sqlOptions: { max: 1 },
    });
    const { sql: control, database: url, close } = database;
    let child;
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
      const seededCrew = await (await fetch(base + "/api/crew")).json();
      assert.deepEqual(
        seededCrew.agents.map(({ templateId }) => templateId),
        ["scout", "patch", "muse", "sage", "pip"],
      );
      assert.deepEqual(
        seededCrew.agents.map(({ enabled }) => enabled),
        [true, true, true, false, false],
      );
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
      const [{ id: noteRelationMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0020_note_relations' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${noteRelationMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE note_relations RENAME TO unavailable_note_relations`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_note_relations RENAME TO note_relations`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: peopleMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0021_people_identity' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${peopleMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE people RENAME TO unavailable_people`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_people RENAME TO people`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: relevanceMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0022_relevance_suggestions' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${relevanceMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE discover_relevance_decisions RENAME TO unavailable_relevance_decisions`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_relevance_decisions RENAME TO discover_relevance_decisions`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: templateMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0023_workspace_templates' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${templateMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: interactionsMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0024_people_interactions' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${interactionsMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: collectionsMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0025_review_collections' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${collectionsMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE review_collection_members RENAME TO unavailable_collection_members`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_collection_members RENAME TO review_collection_members`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE person_interactions RENAME TO unavailable_person_interactions`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_person_interactions RENAME TO person_interactions`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE project_templates RENAME TO unavailable_project_templates`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_project_templates RENAME TO project_templates`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: importLedgerMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0026_synthetic_import_ledger' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${importLedgerMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE import_operation_receipts RENAME TO unavailable_import_operation_receipts`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_import_operation_receipts RENAME TO import_operation_receipts`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: portfolioMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0027_portfolio' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${portfolioMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE portfolio_batch_receipts RENAME TO unavailable_portfolio_batch_receipts`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_portfolio_batch_receipts RENAME TO portfolio_batch_receipts`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: groupingMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0019_quest_grouping' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${groupingMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: movementMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0018_movement_assistant' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${movementMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: weeklyMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0017_weekly_shortlist' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${weeklyMigration})`;
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: galleryMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0036_gallery_occurrences' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${galleryMigration})`;
      await control`ALTER TABLE content_item_gallery_occurrences RENAME TO unavailable_gallery_occurrences`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_gallery_occurrences RENAME TO content_item_gallery_occurrences`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      const [{ id: recurrenceMigration }] =
        await control`DELETE FROM schema_migrations WHERE id = '0028_recurrence' RETURNING id`;
      assert.equal((await fetch(base + "/ready")).status, 503);
      await control`INSERT INTO schema_migrations (id) VALUES (${recurrenceMigration})`;
      await control`ALTER TABLE recurrence_events RENAME TO unavailable_recurrence_events`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE unavailable_recurrence_events RENAME TO recurrence_events`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
      await control`ALTER TABLE import_scope_reviews DISABLE TRIGGER import_scope_reviews_immutable`;
      try {
        assert.equal((await fetch(base + "/ready")).status, 503);
      } finally {
        await control`ALTER TABLE import_scope_reviews ENABLE TRIGGER import_scope_reviews_immutable`;
      }
      assert.equal((await fetch(base + "/ready")).status, 200);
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
          "0007_agents",
          "0008_agent_grants",
          "0009_agent_runs",
          "0010_harness_execution",
          "0011_library_enrichment",
          "0012_library_previews_discover",
          "0013_workstation_relay",
          "0014_library_search_trigrams",
          "0015_quest_prerequisites",
          "0016_media_attachments",
          "0017_weekly_shortlist",
          "0018_movement_assistant",
          "0019_quest_grouping",
          "0020_note_relations",
          "0021_people_identity",
          "0022_relevance_suggestions",
          "0023_workspace_templates",
          "0024_people_interactions",
          "0025_review_collections",
          "0026_synthetic_import_ledger",
          "0027_portfolio",
          "0028_recurrence",
          "0033_m17_coordinator_schema",
          "0034_m17_coordinator_apply_receipts",
          "0036_gallery_occurrences",
          "0038_generated_collection_persistence",
          "0039_people_followups_privacy",
          "0040_import_operation_proofs",
          "0041_reviewed_vault_import",
          "0042_movement_review",
          "0043_movement_review_assistant",
          "0044_project_resume_intent",
          "0045_task_prerequisites",
          "0046_quest_groups",
          "0047_weekly_work_items",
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
      const crewBeforeRestart = await (await fetch(base + "/api/crew")).json();
      const scout = crewBeforeRestart.agents.find(
        ({ templateId }) => templateId === "scout",
      );
      const grantsPath = `/api/crew/${scout.id}/grants`;
      const initialGrants = await (await fetch(base + grantsPath)).json();
      assert.deepEqual(initialGrants.requested, []);
      const requestGrant = (capabilityId, version) =>
        fetch(base + grantsPath, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({ capabilityId, version, enabled: true }),
        });
      const unsupported = await requestGrant("external_action", scout.version);
      assert.equal(unsupported.status, 200);
      const storedGrant = await unsupported.json();
      assert.deepEqual(storedGrant.requested, ["external_action"]);
      assert.deepEqual(storedGrant.effective, []);
      const draftGrant = await requestGrant(
        "write_draft",
        storedGrant.agent.version,
      );
      assert.equal(draftGrant.status, 200);
      assert.deepEqual((await draftGrant.json()).effective, ["write_draft"]);
      assert.equal(
        (await requestGrant("unknown_tool", storedGrant.agent.version)).status,
        400,
      );

      await stopWeb();
      await startWeb(url.href);
      const reopened = await (
        await fetch(base + "/api/library/" + item.id)
      ).json();
      assert.equal(reopened.item.body, item.body);
      assert.equal(reopened.item.id, item.id);
      assert.deepEqual(reopened.item.tags, ["restart test"]);
      const reopenedGrants = await (await fetch(base + grantsPath)).json();
      assert.deepEqual(reopenedGrants.effective, ["write_draft"]);
      assert.ok(reopenedGrants.requested.includes("external_action"));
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
      const crew = await (await fetch(base + "/api/crew")).json();
      assert.deepEqual(
        crew.agents.map(({ templateId }) => templateId),
        ["scout", "patch", "muse", "sage", "pip"],
      );
      assert.equal(
        crew.agents.find(({ templateId }) => templateId === "sage").enabled,
        false,
      );

      async function patch(path, fields) {
        const response = await fetch(base + path, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify(fields),
        });
        assert.equal(response.status, 200);
        return response.json();
      }
      async function homeSection(label) {
        const response = await fetch(base);
        assert.ok(response.ok);
        const html = await response.text();
        const section = html
          .split(`aria-labelledby="${label}"`)[1]
          ?.split("</section>")[0];
        assert.ok(section, `Hideout must show ${label}`);
        return section;
      }
      await patch(`/api/quests/${quest.id}`, {
        version: quest.version,
        status: "in_progress",
      });
      const { quest: review } = await create("/api/quests", {
        title: "A quest in review",
        projectId: project.id,
      });
      await patch(`/api/quests/${review.id}`, {
        version: review.version,
        status: "review",
      });
      const { quest: blocked } = await create("/api/quests", {
        title: "A blocked quest",
        projectId: project.id,
        blockedReason: "Waiting for a source",
      });
      const [{ id: blockedAgentId }] =
        await control`SELECT id FROM agents WHERE template_id='scout'`;
      const blockedOlderRun = randomUUID();
      const blockedLatestRun = randomUUID();
      await control`INSERT INTO agent_runs
        (id, quest_id, agent_id, request_id, scenario, status, scope, error_message, created_at, updated_at)
        VALUES
        (${blockedOlderRun}, ${blocked.id}, ${blockedAgentId}, ${randomUUID()}, 'draft', 'blocked', '{}'::jsonb,
          'Older runner interruption', now() - interval '2 minutes', now() - interval '2 minutes'),
        (${blockedLatestRun}, ${blocked.id}, ${blockedAgentId}, ${randomUUID()}, 'draft', 'blocked', '{}'::jsonb,
          'Latest runner interruption', now() - interval '1 minute', now() - interval '1 minute')`;
      const { quest: ready } = await create("/api/quests", {
        title: "Another ready quest",
        projectId: project.id,
      });
      const { quest: standalone } = await create("/api/quests", {
        title: "Standalone ready quest",
      });
      const { quest: finalReady } = await create("/api/quests", {
        title: "Final ready quest",
        projectId: project.id,
      });
      await control`UPDATE quests SET updated_at = '2001-01-01T00:00:00Z' WHERE id = ${ready.id}`;
      const { project: other } = await create("/api/projects", {
        name: "Archived workspace",
      });
      const { quest: hidden } = await create("/api/quests", {
        title: "Archived workspace quest",
        projectId: other.id,
      });
      await patch(`/api/quests/${hidden.id}`, {
        version: hidden.version,
        status: "in_progress",
      });
      await patch(`/api/projects/${other.id}`, {
        version: other.version,
        state: "archived",
      });
      const { quest: converted } = await create(
        `/api/library/${item.id}/quest`,
        { title: "Converted Library source", projectId: project.id },
      );
      await patch(`/api/quests/${converted.id}`, {
        version: converted.version,
        status: "done",
      });
      const { item: recent } = await create("/api/library", {
        text: "A newer unlinked item",
      });

      const next = await homeSection("next-quest-title");
      assert.ok(next.includes(`/tasks/${quest.id}`));
      const attention = await homeSection("at-camp-title");
      assert.equal((attention.match(/class="activity-card"/g) ?? []).length, 3);
      assert.ok(
        attention.indexOf(`/tasks/${review.id}`) <
          attention.indexOf(`/runs/${blockedLatestRun}`),
      );
      assert.ok(
        attention.includes(`/tasks/${review.id}`) &&
          attention.includes(`/runs/${blockedLatestRun}`) &&
          !attention.includes(`/runs/${blockedOlderRun}`) &&
          attention.includes("Latest runner interruption") &&
          !attention.includes("Older runner interruption"),
      );
      assert.ok(attention.includes(`/tasks/${finalReady.id}`));
      assert.ok(
        !attention.includes(`/tasks/${quest.id}`) &&
          !attention.includes(`/tasks/${ready.id}`),
      );
      const hideout = await (await fetch(base)).text();
      assert.ok(hideout.includes("Linked to this project"));
      assert.ok(hideout.includes(`/library/${item.id}`));
      assert.ok(
        hideout.includes('class="journey-count"') &&
          hideout.includes("All milestones complete"),
      );

      await control`INSERT INTO agent_runs
        (id, quest_id, agent_id, request_id, scenario, status, scope)
        VALUES (${randomUUID()}, ${blocked.id}, ${blockedAgentId}, ${randomUUID()},
          'draft', 'cancelled', '{}'::jsonb)`;
      const afterRetry = await homeSection("at-camp-title");
      assert.ok(afterRetry.includes(`/tasks/${blocked.id}`));
      assert.ok(!afterRetry.includes(`/runs/${blockedLatestRun}`));

      await patch(`/api/projects/${project.id}`, {
        version: projectView.project.version,
        state: "paused",
      });
      assert.ok(
        (await homeSection("next-quest-title")).includes(
          `/tasks/${standalone.id}`,
        ),
      );
      // Weekly planning can still expose the paused task as a manual choice.
      assert.ok(
        !(await homeSection("at-camp-title")).includes(`/tasks/${quest.id}`),
      );
      const pausedHideout = await (await fetch(base)).text();
      assert.ok(pausedHideout.includes("Recently captured"));
      assert.ok(pausedHideout.includes(`/library/${recent.id}`));

      await stopWeb();
      const unavailable = new URL(url);
      unavailable.pathname = "/" + url.pathname.slice(1) + "_absent";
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
      await close();
    }
  },
);
