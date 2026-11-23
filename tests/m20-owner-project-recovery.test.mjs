import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createSyntheticGroupingMediaFixture,
  makeRecords,
  validateBundle,
} from "../scripts/m20-export.mjs";
import { restoreToDisposable } from "../scripts/m20-restore.mjs";

const execute = promisify(execFile);
const exportCli = fileURLToPath(
  new URL("../scripts/m20-export.mjs", import.meta.url),
);

const FIXED_GENERATED_AT = "2026-01-06T00:00:00.000Z";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function seedFixture(sql, fixture, sourceAssetRoot) {
  for (const project of fixture.projects)
    await sql`
      INSERT INTO projects
        (id, owner_key, request_id, name, description, state, archived_from_state,
         last_decision, next_action, checkpoint_at, created_at, updated_at, version)
      VALUES
        (${project.id}, 'local', ${project.requestId}, ${project.name}, ${project.description},
         ${project.state}, ${project.archivedFromState}, ${project.lastDecision},
         ${project.nextAction}, ${project.checkpointAt}::text::timestamptz,
         ${project.createdAt}::text::timestamptz, ${project.updatedAt}::text::timestamptz,
         ${project.version})
    `;
  for (const item of fixture.contentItems)
    await sql`
      INSERT INTO content_items
        (id, owner_key, request_id, kind, title, body, original_url, user_comment,
         original_body, original_user_comment, tags, status, captured_at, archived_at,
         created_at, updated_at, version)
      VALUES
        (${item.id}, 'local', ${item.requestId}, ${item.kind}, ${item.title}, ${item.body},
         ${item.originalUrl}, ${item.userComment}, ${item.originalBody},
         ${item.originalUserComment}, ${item.tags}, ${item.status},
         ${item.capturedAt}::text::timestamptz, ${item.archivedAt}::text::timestamptz,
         ${item.createdAt}::text::timestamptz, ${item.updatedAt}::text::timestamptz,
         ${item.version})
    `;
  for (const milestone of fixture.milestones)
    await sql`
      INSERT INTO project_milestones
        (id, owner_key, request_id, project_id, title, position, completed_at, version)
      VALUES
        (${milestone.id}, 'local', ${milestone.requestId}, ${milestone.projectId},
         ${milestone.title}, ${milestone.position},
         ${milestone.completedAt}::text::timestamptz, ${milestone.version})
    `;
  const orderedQuests = makeRecords(fixture, { schemaVersion: 3 })
    .filter((row) => row.type === "quest")
    .map((row) => row.record);
  for (const quest of orderedQuests)
    await sql`
      INSERT INTO quests
        (id, owner_key, request_id, project_id, title, notes, estimate_minutes, status,
         blocked_reason, source_item_id, parent_quest_id, milestone_id, created_at,
         updated_at, version)
      VALUES
        (${quest.id}, 'local', ${quest.requestId}, ${quest.projectId}, ${quest.title},
         ${quest.notes}, ${quest.estimateMinutes}, ${quest.status}, ${quest.blockedReason},
         ${quest.sourceItemId}, ${quest.parentQuestId}, ${quest.milestoneId},
         ${quest.createdAt}::text::timestamptz, ${quest.updatedAt}::text::timestamptz,
         ${quest.version})
    `;
  for (const prerequisite of fixture.prerequisites)
    await sql`
      INSERT INTO quest_prerequisites
        (id, owner_key, request_id, project_id, quest_id, prerequisite_quest_id, version,
         created_at, removed_at, remove_request_id)
      VALUES
        (${prerequisite.id}, 'local', ${prerequisite.requestId}, ${prerequisite.projectId},
         ${prerequisite.questId}, ${prerequisite.prerequisiteQuestId}, ${prerequisite.version},
         ${prerequisite.createdAt}::text::timestamptz,
         ${prerequisite.removedAt}::text::timestamptz, ${prerequisite.removeRequestId})
    `;
  for (const link of fixture.sourceLinks) {
    if (link.targetType === "project")
      await sql`
        INSERT INTO project_library_items (project_id, item_id, created_at)
        VALUES (${link.targetId}, ${link.itemId}, ${link.createdAt}::text::timestamptz)
      `;
    else
      await sql`
        INSERT INTO quest_library_items (quest_id, item_id, created_at)
        VALUES (${link.targetId}, ${link.itemId}, ${link.createdAt}::text::timestamptz)
      `;
  }
  for (const event of fixture.projectEvents)
    await sql`
      INSERT INTO project_events
        (id, owner_key, project_id, event_type, payload, created_at)
      VALUES
        (${event.id}, 'local', ${event.projectId}, ${event.eventType},
         ${sql.json(event.payload)}, ${event.createdAt}::text::timestamptz)
    `;
  for (const companion of fixture.companions)
    await sql`
      UPDATE agents
      SET template_id = ${companion.templateId}, name = ${companion.name},
          role = ${companion.role}, purpose = ${companion.purpose},
          instructions = ${companion.instructions}, specialties = ${companion.specialties},
          version = ${companion.version},
          created_at = ${companion.createdAt}::text::timestamptz,
          updated_at = ${companion.updatedAt}::text::timestamptz
      WHERE id = ${companion.id} AND owner_key = 'local'
    `;
  for (const attempt of fixture.attempts)
    await sql`
      INSERT INTO agent_runs
        (id, owner_key, quest_id, run_kind, agent_id, request_id, previous_run_id,
         scenario, adapter_id, model, harness_version, started_at, finished_at, status,
         review_state, scope, version, created_at, updated_at)
      VALUES
        (${attempt.id}, 'local', ${attempt.questId}, ${attempt.runKind}, ${attempt.agentId},
         ${attempt.requestId}, ${attempt.previousRunId}, ${attempt.scenario},
         ${attempt.adapterId}, ${attempt.model}, ${attempt.harnessVersion},
         ${attempt.startedAt}::text::timestamptz, ${attempt.finishedAt}::text::timestamptz,
         ${attempt.status},
         ${attempt.reviewState}, ${sql.json(attempt.scope)}, ${attempt.version},
         ${attempt.createdAt}::text::timestamptz, ${attempt.updatedAt}::text::timestamptz)
    `;
  for (const artifact of fixture.artifacts)
    await sql`
      INSERT INTO run_artifacts (id, run_id, body, checksum, created_at)
      VALUES (${artifact.id}, ${artifact.runId}, ${artifact.body}, ${artifact.bodySha256},
              ${artifact.createdAt}::text::timestamptz)
    `;
  for (const event of fixture.runEvents)
    await sql`
      INSERT INTO run_events
        (id, run_id, sequence, type, payload, request_id, created_at)
      VALUES
        (${event.id}, ${event.runId}, ${event.sequence}, ${event.type},
         ${sql.json(event.payload)}, ${event.requestId}, ${event.createdAt}::text::timestamptz)
    `;
  const published = new Set();
  for (const attachment of fixture.attachments) {
    if (!published.has(attachment.sha256)) {
      const directory = join(sourceAssetRoot, attachment.sha256.slice(0, 2));
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, attachment.sha256), attachment.bytes, {
        flag: "wx",
      });
      await sql`
        INSERT INTO content_asset_blobs
          (owner_key, checksum_sha256, byte_size, state, published_at, updated_at)
        VALUES
          ('local', ${attachment.sha256}, ${attachment.byteSize}, 'published',
           ${fixture.generatedAt}::text::timestamptz,
           ${fixture.generatedAt}::text::timestamptz)
      `;
      published.add(attachment.sha256);
    }
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         source_media_type, detected_media_type, checksum_sha256, byte_size,
         position, caption, version, created_at, updated_at)
      VALUES
        (${attachment.id}, 'local', ${attachment.sourceRefs[0].id}, ${attachment.sourceKey},
         ${attachment.originalReference}, ${attachment.sourceMediaType},
         ${attachment.detectedMediaType}, ${attachment.checksumSha256},
         ${attachment.byteSize}, ${attachment.position}, ${attachment.caption}, 1,
         ${fixture.generatedAt}::text::timestamptz,
         ${fixture.generatedAt}::text::timestamptz)
    `;
  }
}

test(
  "owner-selected CLI publishes and independently restores a representative project",
  {
    skip: !process.env.TEST_DATABASE_URL || process.platform !== "linux",
    timeout: 180_000,
  },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const fixture = createSyntheticGroupingMediaFixture();
    const root = await mkdtemp(join(tmpdir(), "m20-owner-recovery-"));
    const sourceAssetRoot = await mkdtemp(join(root, "source-assets-"));
    const destinationAssetRoot = await mkdtemp(
      join(root, "destination-assets-"),
    );
    const exportRoot = await mkdtemp(join(root, "exports-"));
    const destinationParent = join(exportRoot, "nested");
    const bundle = join(destinationParent, "project-bundle");
    await mkdir(destinationParent, { mode: 0o700 });
    try {
      await withDisposableDatabase(
        "momentum_m20_owner_source",
        async (source) => {
          await seedFixture(source.sql, fixture, sourceAssetRoot);
          const [sourcePrecision] = await source.sql`
            SELECT
              (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
               FROM projects WHERE id = ${fixture.projects[0].id}) AS project_created,
              (SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
               FROM agent_runs WHERE id = ${fixture.attempts[0].id}) AS run_started,
              (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
               FROM run_events WHERE id = ${fixture.runEvents[0].id}) AS event_created,
              (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
               FROM run_artifacts WHERE id = ${fixture.artifacts[0].id}) AS artifact_created
          `;
          assert.deepEqual(sourcePrecision, {
            project_created: fixture.projects[0].createdAt,
            run_started: fixture.attempts[0].startedAt,
            event_created: fixture.runEvents[0].createdAt,
            artifact_created: fixture.artifacts[0].createdAt,
          });
          const cliOutput = await execute(
            process.execPath,
            [
              exportCli,
              "--project",
              fixture.projects[0].id,
              "--export-root",
              exportRoot,
              "--out",
              bundle,
              "--asset-root",
              sourceAssetRoot,
              "--generated-at",
              FIXED_GENERATED_AT,
            ],
            {
              env: { ...process.env, DATABASE_URL: source.url },
              windowsHide: true,
            },
          );
          assert.equal(cliOutput.stderr, "");
          assert.equal(cliOutput.stdout.includes(exportRoot), false);
          assert.equal(cliOutput.stdout.includes(sourceAssetRoot), false);
          const published = JSON.parse(cliOutput.stdout.trim());
          assert.equal(published.projectId, fixture.projects[0].id);
          assert.equal(published.schemaVersion, 3);
          const validated = await validateBundle(bundle, {
            includeRecords: true,
          });
          assert.equal(validated.manifest.recordCounts.note_relation, 0);
          assert.equal(validated.manifest.recordCounts.attachment, 3);
          assert.equal(
            validated.manifest.recordsSha256,
            published.recordsSha256,
          );
          for (const attempt of fixture.attempts) {
            const exportedAttempt = validated.rows.find(
              (row) => row.type === "attempt" && row.id === attempt.id,
            );
            assert.ok(exportedAttempt);
            assert.deepEqual(
              exportedAttempt.record.reviewDecisions,
              attempt.reviewDecisions,
            );
          }
          const [sourceCounts] = await source.sql`
            SELECT
              (SELECT count(*) FROM projects) AS projects,
              (SELECT count(*) FROM quests) AS quests,
              (SELECT count(*) FROM content_item_attachments) AS attachments
          `;
          assert.deepEqual(
            Object.fromEntries(
              Object.entries(sourceCounts).map(([key, value]) => [
                key,
                Number(value),
              ]),
            ),
            { projects: 1, quests: 2, attachments: 3 },
          );
          await withDisposableDatabase(
            "momentum_m20_owner_destination",
            async (destination) => {
              const first = await restoreToDisposable({
                sandbox: destination.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot: destinationAssetRoot,
              });
              assert.equal(first.mode, "restored");
              assert.equal(first.restoredMedia, 3);
              const [restored] = await destination.sql`
                SELECT
                  (SELECT count(*) FROM projects) AS projects,
                  (SELECT count(*) FROM quests) AS quests,
                  (SELECT count(*) FROM quest_prerequisites) AS prerequisites,
                  (SELECT count(*) FROM project_library_items) AS project_links,
                  (SELECT count(*) FROM quest_library_items) AS quest_links,
                  (SELECT count(*) FROM content_item_attachments) AS attachments,
                  (SELECT count(*) FROM content_asset_blobs) AS blobs,
                  (SELECT count(*) FROM run_artifacts) AS artifacts
              `;
              assert.deepEqual(
                Object.fromEntries(
                  Object.entries(restored).map(([key, value]) => [
                    key,
                    Number(value),
                  ]),
                ),
                {
                  projects: 1,
                  quests: 2,
                  prerequisites: 1,
                  project_links: 1,
                  quest_links: 1,
                  attachments: 3,
                  blobs: 2,
                  artifacts: 2,
                },
              );
              const [restoredProject] = await destination.sql`
                SELECT id, name, version FROM projects WHERE id = ${fixture.projects[0].id}
              `;
              assert.deepEqual(restoredProject, {
                id: fixture.projects[0].id,
                name: fixture.projects[0].name,
                version: fixture.projects[0].version,
              });
              const [destinationPrecision] = await destination.sql`
                SELECT
                  (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                   FROM projects WHERE id = ${fixture.projects[0].id}) AS project_created,
                  (SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                   FROM agent_runs WHERE id = ${fixture.attempts[0].id}) AS run_started,
                  (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                   FROM run_events WHERE id = ${fixture.runEvents[0].id}) AS event_created,
                  (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                   FROM run_artifacts WHERE id = ${fixture.artifacts[0].id}) AS artifact_created
              `;
              assert.deepEqual(destinationPrecision, {
                project_created: fixture.projects[0].createdAt,
                run_started: fixture.attempts[0].startedAt,
                event_created: fixture.runEvents[0].createdAt,
                artifact_created: fixture.artifacts[0].createdAt,
              });
              const restoredQuests = await destination.sql`
                SELECT id, parent_quest_id, milestone_id
                FROM quests ORDER BY id
              `;
              assert.deepEqual(
                Array.from(restoredQuests),
                fixture.quests
                  .map((quest) => ({
                    id: quest.id,
                    parent_quest_id: quest.parentQuestId,
                    milestone_id: quest.milestoneId,
                  }))
                  .sort((left, right) => left.id.localeCompare(right.id)),
              );
              const restoredArtifacts = await destination.sql`
                SELECT id, run_id, checksum FROM run_artifacts ORDER BY id
              `;
              assert.deepEqual(
                Array.from(restoredArtifacts),
                fixture.artifacts
                  .map((artifact) => ({
                    id: artifact.id,
                    run_id: artifact.runId,
                    checksum: artifact.bodySha256,
                  }))
                  .sort((left, right) => left.id.localeCompare(right.id)),
              );
              const restoredBytes = await readFile(
                join(
                  destinationAssetRoot,
                  fixture.attachments[0].sha256.slice(0, 2),
                  fixture.attachments[0].sha256,
                ),
              );
              assert.equal(
                digest(restoredBytes),
                fixture.attachments[0].sha256,
              );
              const replay = await restoreToDisposable({
                sandbox: destination.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot: destinationAssetRoot,
              });
              assert.equal(replay.mode, "replay");
              assert.equal(replay.restoredMedia, 3);

              const { chromium, expect } = await import("@playwright/test");
              const [browserQuest] = await destination.sql`
                SELECT id, source_item_id FROM quests
                WHERE id = ${fixture.quests[0].id}
              `;
              const [browserRun] = await destination.sql`
                SELECT id FROM agent_runs
                WHERE id = ${fixture.attempts[1].id} AND review_state = 'accepted'
              `;
              const [browserMedia] = await destination.sql`
                SELECT checksum_sha256 FROM content_item_attachments
                WHERE content_item_id = ${browserQuest.source_item_id} AND position = 1
              `;
              const [browserArtifact] = await destination.sql`
                SELECT body, checksum FROM run_artifacts
                WHERE run_id = ${browserRun.id}
              `;
              assert.equal(
                digest(browserArtifact.body),
                browserArtifact.checksum,
              );

              const listener = createServer();
              listener.listen(0, "127.0.0.1");
              await once(listener, "listening");
              const port = String(listener.address().port);
              listener.close();
              await once(listener, "close");
              const base = "http://127.0.0.1:" + port;
              const web = spawn(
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
                    DATABASE_URL: destination.url,
                    MOMENTUM_ASSET_ROOT: destinationAssetRoot,
                  },
                  stdio: "ignore",
                },
              );
              const webClosed = once(web, "close");
              let browser;
              try {
                let ready = false;
                for (let count = 0; count < 100; count++) {
                  if ((await fetch(base + "/ready").catch(() => null))?.ok) {
                    ready = true;
                    break;
                  }
                  assert.equal(
                    web.exitCode,
                    null,
                    "Recovery test server exited.",
                  );
                  await delay(100);
                }
                assert.ok(ready, "Recovery test server never became ready.");
                browser = await chromium.launch();
                for (const width of [393, 1440]) {
                  const page = await browser.newPage({
                    viewport: { width, height: 900 },
                    acceptDownloads: true,
                  });
                  const assertNoOverflow = async () => {
                    assert.equal(
                      await page.evaluate(
                        () =>
                          Math.max(
                            document.documentElement.scrollWidth,
                            document.body?.scrollWidth ?? 0,
                          ) <= window.innerWidth,
                      ),
                      true,
                      `Unexpected horizontal overflow at ${width}px`,
                    );
                  };
                  try {
                    const projectPath = `/quests/projects/${fixture.projects[0].id}`;
                    const questPath = `/quests/${browserQuest.id}`;
                    const itemPath = `/library/${browserQuest.source_item_id}`;
                    const runPath = `/runs/${browserRun.id}`;
                    await page.goto(base + projectPath);
                    await expect(
                      page.getByRole("heading", { level: 1 }),
                    ).toContainText(fixture.projects[0].name);
                    await page
                      .locator(`a[href="${questPath}"]`)
                      .first()
                      .click();
                    await expect(page).toHaveURL(base + questPath);
                    await expect(
                      page.getByRole("heading", { level: 1 }),
                    ).toContainText("Verify portable recovery");
                    await assertNoOverflow();
                    await page
                      .getByRole("region", { name: "Library", exact: true })
                      .locator(`a[href="${itemPath}"]`)
                      .first()
                      .click();
                    await expect(page).toHaveURL(base + itemPath);
                    await expect(
                      page.getByRole("heading", { name: "Gallery" }),
                    ).toBeVisible();
                    await assertNoOverflow();
                    await page
                      .getByRole("button", { name: "Next gallery item" })
                      .click();
                    const downloaded = page.waitForEvent("download");
                    await page
                      .getByRole("link", { name: /Download.*HEIC/i })
                      .click();
                    const file = await downloaded;
                    assert.equal(
                      digest(await readFile(await file.path())),
                      browserMedia.checksum_sha256,
                    );
                    await file.delete();

                    await page.goto(base + questPath);
                    await page
                      .getByRole("list", { name: "Run history" })
                      .locator(`a[href="${runPath}"]`)
                      .click();
                    await expect(page).toHaveURL(base + runPath);
                    await expect(
                      page.getByText("Capabilities · Not recorded"),
                    ).toBeVisible();
                    await expect(
                      page
                        .getByText(/Accepted recovery draft based on/)
                        .first(),
                    ).toBeVisible();
                    await assertNoOverflow();
                    const response = await page.request.get(
                      base + "/api" + runPath,
                    );
                    assert.equal(response.status(), 200);
                    const payload = await response.json();
                    assert.equal(payload.run.reviewState, "accepted");
                    assert.equal(
                      payload.artifact.checksum,
                      browserArtifact.checksum,
                    );
                    assert.equal(
                      digest(payload.artifact.body),
                      browserArtifact.checksum,
                    );
                  } finally {
                    await page.close();
                  }
                }
              } finally {
                if (browser) await browser.close();
                web.kill();
                await webClosed;
              }
            },
            { resources: [] },
          );
        },
        { resources: [] },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
