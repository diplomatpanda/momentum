import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
const root = fileURLToPath(new URL("../", import.meta.url));

async function importRoutes(databaseUrl) {
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: {
      "@": root,
      "server-only": "next/dist/compiled/server-only/empty.js",
    },
  });
  const modules = await Promise.all([
    jiti.import("../app/api/recurrences/preview/route.ts"),
    jiti.import("../app/api/recurrences/route.ts"),
    jiti.import("../app/api/recurrences/[id]/route.ts"),
    jiti.import("../app/api/recurrences/[id]/occurrences/route.ts"),
    jiti.import(
      "../app/api/recurrences/[id]/occurrences/[key]/preview/route.ts",
    ),
    jiti.import("../app/api/recurrences/[id]/occurrences/[key]/skip/route.ts"),
    jiti.import(
      "../app/api/recurrences/[id]/occurrences/[key]/reschedule/route.ts",
    ),
    jiti.import("../app/api/recurrences/[id]/preview-update/route.ts"),
    jiti.import("../app/api/recurrences/[id]/update/route.ts"),
  ]);
  return {
    preview: modules[0],
    collection: modules[1],
    detail: modules[2],
    occurrences: modules[3],
    occurrencePreview: modules[4],
    skip: modules[5],
    reschedule: modules[6],
    seriesPreview: modules[7],
    update: modules[8],
    restore() {
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
    },
  };
}

function jsonRequest(url, body, headers = {}) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function schedule() {
  return {
    timezone: "UTC",
    startDate: "2026-03-02",
    endDate: null,
    frequency: "daily",
    interval: 1,
    dueOffsetDays: 2,
  };
}

test(
  "real recurrence routes settle calendar dates without pre-seeded occurrences",
  { skip: !canUseDatabase, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("m13_calendar_api", async ({ sql, url }) => {
      const routes = await importRoutes(url);
      const endpoint = "http://momentum.test/api/recurrences";
      const headers = { origin: "http://momentum.test", host: "momentum.test" };
      const day = (offset) => {
        const date = new Date();
        date.setUTCDate(date.getUTCDate() + offset);
        return date.toISOString().slice(0, 10);
      };
      const calendar = { ...schedule(), startDate: day(-1) };
      try {
        const projectTemplate = randomUUID();
        const questTemplate = randomUUID();
        await sql`
          INSERT INTO project_templates (id,request_id,name,created_at,updated_at)
          VALUES (${projectTemplate},${randomUUID()},'Recurring project',now(),now())
        `;
        await sql`
          INSERT INTO quest_templates (id,request_id,project_template_id,title,created_at,updated_at)
          VALUES
            (${randomUUID()},${randomUUID()},${projectTemplate},'Recurring child',now(),now()),
            (${questTemplate},${randomUUID()},NULL,'Recurring quest',now(),now())
        `;

        async function create(mode, templateId, targetProjectId = null) {
          const body = {
            mode,
            templateId,
            templateVersion: 1,
            targetProjectId,
            targetProjectVersion: targetProjectId ? 1 : null,
            schedule: calendar,
          };
          const preview = await routes.preview.POST(
            jsonRequest(endpoint + "/preview", {
              ...body,
              evaluationDate: day(0),
            }),
          );
          assert.equal(preview.status, 200);
          const response = await routes.collection.POST(
            jsonRequest(
              endpoint,
              {
                ...body,
                requestId: randomUUID(),
                previewFingerprint: (await preview.json()).fingerprint,
              },
              headers,
            ),
          );
          const created = await response.json();
          assert.equal(response.status, 201, JSON.stringify(created));
          return created.recurrence.id;
        }

        function context(id, offset) {
          return {
            params: Promise.resolve({ id, key: `${id}:${day(offset)}` }),
          };
        }

        async function occurrencePreview(id, offset, body) {
          const response = body
            ? await routes.occurrencePreview.POST(
                jsonRequest(endpoint, body),
                context(id, offset),
              )
            : await routes.occurrencePreview.GET(
                new Request(endpoint),
                context(id, offset),
              );
          const value = await response.json();
          assert.equal(response.status, 200, JSON.stringify(value));
          return value;
        }

        function command(preview) {
          return {
            requestId: randomUUID(),
            recurrenceVersion: preview.recurrenceVersion,
            occurrenceKey: preview.occurrenceKey,
            occurrenceVersion: preview.occurrenceVersion,
            previewFingerprint: preview.fingerprint,
          };
        }

        const projectSeries = await create("project", projectTemplate);
        const questSeries = await create("quest", questTemplate);
        const projectPreview = await occurrencePreview(projectSeries, 0);
        const questPreview = await occurrencePreview(questSeries, 0);
        const skip = { action: "skip", reason: "Reviewed for this date" };
        const skipPreview = await occurrencePreview(questSeries, -1, skip);
        const move = { action: "reschedule", effectiveScheduledOn: day(5) };
        const movePreview = await occurrencePreview(questSeries, 1, move);
        for (const preview of [
          projectPreview,
          questPreview,
          skipPreview,
          movePreview,
        ]) {
          assert.equal(preview.occurrenceId, null);
          assert.equal(preview.occurrenceVersion, null);
        }
        const [{ count: before }] =
          await sql`SELECT count(*) FROM recurrence_occurrences`;
        assert.equal(Number(before), 0);

        const createProject = command(projectPreview);
        await sql.unsafe(`
          CREATE FUNCTION m13_fixture_interrupt() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'synthetic interruption before recurrence commit'; END;
          $$;
          CREATE TRIGGER m13_fixture_interrupt BEFORE INSERT ON recurrence_events
          FOR EACH ROW EXECUTE FUNCTION m13_fixture_interrupt();
        `);
        try {
          const error = await routes.occurrences.POST(
            jsonRequest(endpoint, createProject, headers),
            context(projectSeries, 0),
          );
          assert.equal(error.status, 503);
          const [counts] = await sql`
            SELECT
              (SELECT count(*)::int FROM recurrence_occurrences) AS occurrences,
              (SELECT count(*)::int FROM projects WHERE recurrence_id=${projectSeries}) AS projects,
              (SELECT count(*)::int FROM quests WHERE recurrence_id=${projectSeries}) AS quests,
              (SELECT count(*)::int FROM recurrence_receipts WHERE request_id=${createProject.requestId}) AS receipts
          `;
          assert.deepEqual(
            { ...counts },
            { occurrences: 0, projects: 0, quests: 0, receipts: 0 },
          );
        } finally {
          await sql.unsafe(
            "DROP TRIGGER m13_fixture_interrupt ON recurrence_events",
          );
        }
        const projects = await Promise.all(
          [createProject, { ...createProject, requestId: randomUUID() }].map(
            (body) =>
              routes.occurrences.POST(
                jsonRequest(endpoint, body, headers),
                context(projectSeries, 0),
              ),
          ),
        );
        assert.deepEqual(
          projects.map(({ status }) => status).sort(),
          [201, 409],
        );
        const createdProject = await projects
          .find(({ status }) => status === 201)
          .json();
        assert.ok(createdProject.receipt.projectId);
        assert.equal(createdProject.receipt.questIds.length, 1);

        const createQuest = command(questPreview);
        const quest = await routes.occurrences.POST(
          jsonRequest(endpoint, createQuest, headers),
          context(questSeries, 0),
        );
        const questResult = await quest.json();
        assert.equal(quest.status, 201, JSON.stringify(questResult));
        assert.equal(questResult.receipt.projectId, null);
        assert.equal(questResult.receipt.questIds.length, 1);

        const skipResponse = await routes.skip.POST(
          jsonRequest(
            endpoint,
            { ...command(skipPreview), reason: skip.reason },
            headers,
          ),
          context(questSeries, -1),
        );
        assert.equal(skipResponse.status, 200);
        assert.equal((await skipResponse.json()).receipt.state, "skipped");
        const moveResponse = await routes.reschedule.POST(
          jsonRequest(
            endpoint,
            { ...command(movePreview), effectiveScheduledOn: day(5) },
            headers,
          ),
          context(questSeries, 1),
        );
        const moved = await moveResponse.json();
        assert.equal(moveResponse.status, 200, JSON.stringify(moved));
        assert.equal(moved.receipt.originalScheduledOn, day(1));
        assert.equal(moved.receipt.effectiveDueOn, day(7));
        assert.equal(moved.receipt.state, "pending");

        const detailResponse = await routes.detail.GET(
          new Request(endpoint),
          context(questSeries, 0),
        );
        const detail = await detailResponse.json();
        assert.equal(detailResponse.status, 200, JSON.stringify(detail));
        assert.ok(
          detail.dates.some(
            (date) =>
              date.occurrenceKey === movePreview.occurrenceKey &&
              date.effectiveScheduledOn === day(5),
          ),
        );
        assert.equal(
          detail.dates.filter((date) => date.effectiveScheduledOn === day(5))
            .length,
          1,
        );
        assert.ok(
          !detail.dates.some(
            (date) => date.occurrenceKey === skipPreview.occurrenceKey,
          ),
        );

        const replacement = randomUUID();
        await sql`
          INSERT INTO quest_templates (id,request_id,title,created_at,updated_at)
          VALUES (${replacement},${randomUUID()},'Replacement quest',now(),now())
        `;
        const edit = {
          recurrenceVersion: 1,
          templateId: replacement,
          templateVersion: 1,
          schedule: { ...calendar, startDate: day(3), dueOffsetDays: 0 },
          effectiveFrom: day(3),
        };
        const reviewedResponse = await routes.seriesPreview.POST(
          jsonRequest(endpoint, edit, headers),
          context(questSeries, 0),
        );
        const reviewed = await reviewedResponse.json();
        assert.equal(reviewedResponse.status, 200, JSON.stringify(reviewed));
        const editedResponse = await routes.update.POST(
          jsonRequest(
            endpoint,
            {
              ...edit,
              requestId: randomUUID(),
              previewFingerprint: reviewed.fingerprint,
            },
            headers,
          ),
          context(questSeries, 0),
        );
        const edited = await editedResponse.json();
        assert.equal(editedResponse.status, 201, JSON.stringify(edited));
        assert.equal(edited.recurrence.version, 2);

        async function createFromDate(offset) {
          const preview = await occurrencePreview(questSeries, offset);
          const response = await routes.occurrences.POST(
            jsonRequest(endpoint, command(preview), headers),
            context(questSeries, offset),
          );
          const result = await response.json();
          assert.equal(response.status, 201, JSON.stringify(result));
          const [{ source_template_id }] = await sql`
            SELECT source_template_id FROM quests WHERE id=${result.receipt.questIds[0]}
          `;
          return {
            templateId: source_template_id,
            dueOn: result.receipt.effectiveDueOn,
          };
        }
        assert.deepEqual(await createFromDate(1), {
          templateId: questTemplate,
          dueOn: day(7),
        });
        assert.deepEqual(await createFromDate(3), {
          templateId: replacement,
          dueOn: day(3),
        });

        const replay = await routes.occurrences.POST(
          jsonRequest(endpoint, createQuest, headers),
          context(questSeries, 0),
        );
        assert.equal(replay.status, 200);
        assert.deepEqual((await replay.json()).receipt, questResult.receipt);

        const target = randomUUID();
        await sql`
          INSERT INTO projects (id,request_id,name,state,created_at,updated_at)
          VALUES (${target},${randomUUID()},'Recurring quest target','active',now(),now())
        `;
        const linkedSeries = await create("quest", questTemplate, target);
        const targetPreview = await occurrencePreview(linkedSeries, 0);
        await sql`UPDATE projects SET version=version+1 WHERE id=${target}`;
        const staleTargetResponse = await routes.occurrences.POST(
          jsonRequest(endpoint, command(targetPreview), headers),
          context(linkedSeries, 0),
        );
        assert.equal(staleTargetResponse.status, 409);
        const refreshedTarget = await occurrencePreview(linkedSeries, 0);
        const linkedResponse = await routes.occurrences.POST(
          jsonRequest(endpoint, command(refreshedTarget), headers),
          context(linkedSeries, 0),
        );
        const linkedResult = await linkedResponse.json();
        assert.equal(linkedResponse.status, 201, JSON.stringify(linkedResult));
        const [{ project_id }] = await sql`
          SELECT project_id FROM quests WHERE id=${linkedResult.receipt.questIds[0]}
        `;
        assert.equal(project_id, target);
      } finally {
        routes.restore();
      }
    });
  },
);

test(
  "recurrence API exposes reviewed create/materialize/skip/reschedule and history",
  { skip: !canUseDatabase, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("m13_recur_api", async ({ sql, url }) => {
      const routes = await importRoutes(url);
      try {
        const now = "2026-03-01T12:00:00.000Z";
        const templateId = randomUUID();
        await sql`
          INSERT INTO project_templates
            (id,owner_key,request_id,name,description,version,created_at,updated_at)
          VALUES
            (${templateId},'local',${randomUUID()},'API project','',3,${now},${now})
        `;
        const previewResponse = await routes.preview.POST(
          jsonRequest("http://momentum.test/api/recurrences/preview", {
            mode: "project",
            templateId,
            templateVersion: 3,
            schedule: schedule(),
            evaluationDate: "2026-03-01",
            count: 2,
          }),
        );
        assert.equal(previewResponse.status, 200);
        const preview = await previewResponse.json();
        const requestId = randomUUID();
        const createResponse = await routes.collection.POST(
          jsonRequest(
            "http://momentum.test/api/recurrences",
            {
              requestId,
              mode: "project",
              templateId,
              templateVersion: 3,
              schedule: schedule(),
              previewFingerprint: preview.fingerprint,
            },
            { origin: "http://momentum.test", host: "momentum.test" },
          ),
        );
        assert.equal(createResponse.status, 201);
        const created = await createResponse.json();
        const recurrenceId = created.recurrence.id;
        const occurrenceRows = [
          ["rec:2026-03-02", "2026-03-02", "2026-03-04"],
          ["rec:2026-03-03", "2026-03-03", "2026-03-05"],
          ["rec:2026-03-04", "2026-03-04", "2026-03-06"],
        ];
        for (const [key, original, due] of occurrenceRows)
          await sql`
            INSERT INTO recurrence_occurrences
              (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
               effective_scheduled_on,effective_due_on,state,version)
            VALUES
              (${randomUUID()},'local',${recurrenceId},${key},${original},
               ${original},${due},'pending',1)
          `;
        const materializePreviewResponse = await routes.occurrencePreview.GET(
          new Request("http://momentum.test/api/recurrences/" + recurrenceId),
          {
            params: Promise.resolve({
              id: recurrenceId,
              key: "rec:2026-03-02",
            }),
          },
        );
        assert.equal(materializePreviewResponse.status, 200);
        const materializePreview = await materializePreviewResponse.json();
        const materializeResponse = await routes.occurrences.POST(
          jsonRequest(
            "http://momentum.test/api/recurrences/" + recurrenceId,
            {
              requestId: randomUUID(),
              occurrenceKey: "rec:2026-03-02",
              recurrenceVersion: 1,
              occurrenceVersion: 1,
              previewFingerprint: materializePreview.fingerprint,
            },
            { origin: "http://momentum.test", host: "momentum.test" },
          ),
          { params: Promise.resolve({ id: recurrenceId }) },
        );
        assert.equal(materializeResponse.status, 201);
        const materialized = await materializeResponse.json();
        const replay = await routes.occurrences.POST(
          jsonRequest(
            "http://momentum.test/api/recurrences/" + recurrenceId,
            {
              requestId: materialized.receipt.requestId,
              occurrenceKey: "rec:2026-03-02",
              recurrenceVersion: 1,
              occurrenceVersion: 1,
              previewFingerprint: materializePreview.fingerprint,
            },
            { origin: "http://momentum.test", host: "momentum.test" },
          ),
          { params: Promise.resolve({ id: recurrenceId }) },
        );
        assert.equal(replay.status, 200);
        assert.equal((await replay.json()).replayed, true);

        const skipPreviewResponse = await routes.occurrencePreview.POST(
          jsonRequest("http://momentum.test/api/recurrences/" + recurrenceId, {
            action: "skip",
            reason: "Owner reviewed this occurrence.",
          }),
          {
            params: Promise.resolve({
              id: recurrenceId,
              key: "rec:2026-03-03",
            }),
          },
        );
        const skipPreview = await skipPreviewResponse.json();
        const skipResponse = await routes.skip.POST(
          jsonRequest(
            "http://momentum.test/api/recurrences/" + recurrenceId,
            {
              requestId: randomUUID(),
              recurrenceVersion: 1,
              occurrenceVersion: 1,
              previewFingerprint: skipPreview.fingerprint,
              reason: "Owner reviewed this occurrence.",
            },
            { origin: "http://momentum.test", host: "momentum.test" },
          ),
          {
            params: Promise.resolve({
              id: recurrenceId,
              key: "rec:2026-03-03",
            }),
          },
        );
        assert.equal(skipResponse.status, 200);

        const movePreviewResponse = await routes.occurrencePreview.POST(
          jsonRequest("http://momentum.test/api/recurrences/" + recurrenceId, {
            action: "reschedule",
            effectiveScheduledOn: "2026-03-06",
          }),
          {
            params: Promise.resolve({
              id: recurrenceId,
              key: "rec:2026-03-04",
            }),
          },
        );
        const movePreview = await movePreviewResponse.json();
        const moveResponse = await routes.reschedule.POST(
          jsonRequest(
            "http://momentum.test/api/recurrences/" + recurrenceId,
            {
              requestId: randomUUID(),
              recurrenceVersion: 1,
              occurrenceVersion: 1,
              previewFingerprint: movePreview.fingerprint,
              effectiveScheduledOn: "2026-03-06",
            },
            { origin: "http://momentum.test", host: "momentum.test" },
          ),
          {
            params: Promise.resolve({
              id: recurrenceId,
              key: "rec:2026-03-04",
            }),
          },
        );
        assert.equal(moveResponse.status, 200);

        const historyResponse = await routes.detail.GET(
          new Request("http://momentum.test/api/recurrences/" + recurrenceId),
          { params: Promise.resolve({ id: recurrenceId }) },
        );
        assert.equal(historyResponse.status, 200);
        const history = await historyResponse.json();
        assert.equal(history.occurrences.length, 3);
        assert.deepEqual(
          history.events.map((event) => event.eventType),
          [
            "recurrence_created",
            "recurrence_occurrence_materialized",
            "recurrence_occurrence_skipped",
            "recurrence_occurrence_rescheduled",
          ],
        );
        assert.deepEqual(
          history.occurrences.map((item) => item.state),
          ["materialized", "skipped", "pending"],
        );
        const historyPage = await routes.detail.GET(
          new Request(
            "http://momentum.test/api/recurrences/" + recurrenceId + "?limit=1",
          ),
          { params: Promise.resolve({ id: recurrenceId }) },
        );
        assert.equal(historyPage.status, 200);
        const firstPage = await historyPage.json();
        assert.equal(firstPage.occurrences.length, 1);
        assert.equal(firstPage.events.length, 1);
        assert.ok(firstPage.continuation.nextCursor);
        const nextHistoryPage = await routes.detail.GET(
          new Request(
            "http://momentum.test/api/recurrences/" +
              recurrenceId +
              "?limit=1&cursor=" +
              encodeURIComponent(firstPage.continuation.nextCursor),
          ),
          { params: Promise.resolve({ id: recurrenceId }) },
        );
        assert.equal(nextHistoryPage.status, 200);
        const secondPage = await nextHistoryPage.json();
        assert.equal(secondPage.occurrences.length, 1);
        assert.equal(secondPage.events.length, 1);
        assert.equal(firstPage.events[0].id, history.events[0].id);
        assert.equal(secondPage.events[0].id, history.events[1].id);
        assert.notEqual(
          secondPage.occurrences[0].id,
          firstPage.occurrences[0].id,
        );
        const crossOrigin = await routes.collection.POST(
          jsonRequest(
            "http://momentum.test/api/recurrences",
            {
              requestId: randomUUID(),
              mode: "project",
              templateId,
              templateVersion: 3,
              schedule: schedule(),
              previewFingerprint: preview.fingerprint,
            },
            { origin: "https://evil.example", host: "momentum.test" },
          ),
        );
        assert.equal(crossOrigin.status, 403);
      } finally {
        routes.restore();
      }
    });
  },
);

test("recurrence routes reject oversized, unknown schedule, and cross-origin input before accessing the database", async () => {
  const routes = await importRoutes("postgres://invalid.invalid/momentum");
  try {
    const oversized = await routes.preview.POST(
      new Request("http://momentum.test/api/recurrences/preview", {
        method: "POST",
        body: "{".padEnd(140 * 1024, "x"),
      }),
    );
    assert.equal(oversized.status, 413);
    const oversizedAction = await routes.collection.POST(
      new Request("http://momentum.test/api/recurrences", {
        method: "POST",
        body: "{".padEnd(140 * 1024, "x"),
      }),
    );
    assert.equal(oversizedAction.status, 413);

    const unknownSchedule = await routes.preview.POST(
      jsonRequest("http://momentum.test/api/recurrences/preview", {
        mode: "project",
        templateId: randomUUID(),
        templateVersion: 1,
        schedule: { ...schedule(), unsupported: true },
        evaluationDate: "2026-03-01",
      }),
    );
    assert.equal(unknownSchedule.status, 400);

    const crossOrigin = await routes.collection.POST(
      jsonRequest(
        "http://momentum.test/api/recurrences",
        {},
        { origin: "https://evil.example", host: "momentum.test" },
      ),
    );
    assert.equal(crossOrigin.status, 403);
  } finally {
    routes.restore();
  }
});

test(
  "recurrence routes fail closed when the migration or a recurrence table is missing",
  { skip: !canUseDatabase, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "m13_recurrence_gate",
      async ({ sql, url }) => {
        const routes = await importRoutes(url);
        try {
          const read = () =>
            routes.collection.GET(
              new Request("http://momentum.test/api/recurrences"),
            );
          assert.equal((await read()).status, 200);
          await sql`DELETE FROM schema_migrations WHERE id='0028_recurrence'`;
          const response = await read();
          assert.equal(response.status, 503);
          assert.match(
            (await response.json()).error,
            /recurrence is unavailable/i,
          );
          assert.equal(response.headers.get("cache-control"), "no-store");
          await sql`INSERT INTO schema_migrations (id) VALUES ('0028_recurrence')`;
          await sql`ALTER TABLE recurrence_events RENAME TO unavailable_recurrence_events`;
          try {
            assert.equal((await read()).status, 503);
          } finally {
            await sql`ALTER TABLE unavailable_recurrence_events RENAME TO recurrence_events`;
          }
          assert.equal((await read()).status, 200);
        } finally {
          routes.restore();
        }
      },
    );
  },
);
