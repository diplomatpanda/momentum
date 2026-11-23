import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withRecurrenceDatabase } from "./m13-recurrence-fixture.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
const root = fileURLToPath(new URL("../", import.meta.url));

async function importSeries(databaseUrl) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  try {
    const module = await jiti.import("../lib/db/recurrence-series.ts");
    return {
      ...module,
      recurrence: await jiti.import("../lib/db/recurrence.ts"),
      restore() {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      },
    };
  } catch (error) {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    throw error;
  }
}

function daily(startDate = "2026-04-01") {
  return {
    timezone: "UTC",
    startDate,
    endDate: null,
    frequency: "daily",
    interval: 1,
    dueOffsetDays: 0,
  };
}

test(
  "series update preserves history, pins the reviewed template and replays exactly",
  { skip: !canUseDatabase, timeout: 120_000 },
  async () => {
    await withRecurrenceDatabase("m13_recur_series", async ({ sql, url }) => {
      const series = await importSeries(url);
      const recurrence = series.recurrence;
      const now = "2026-03-01T12:00:00.000Z";
      const templateId = randomUUID();
      const replacementTemplateId = randomUUID();
      for (const [id, name, version] of [
        [templateId, "Original project", 1],
        [replacementTemplateId, "Replacement project", 2],
      ]) {
        await sql`
          INSERT INTO project_templates
            (id,owner_key,request_id,name,description,version,created_at,updated_at)
          VALUES
            (${id},'local',${randomUUID()},${name},'',${version},${now},${now})
        `;
      }
      const preview = await recurrence.previewRecurrence({
        mode: "project",
        templateId,
        templateVersion: 1,
        schedule: daily(),
        evaluationDate: "2026-03-01",
        count: 2,
      });
      const created = await recurrence.createRecurrence({
        requestId: randomUUID(),
        mode: "project",
        templateId,
        templateVersion: 1,
        schedule: daily(),
        previewFingerprint: preview.fingerprint,
      });
      await sql`
        INSERT INTO recurrence_occurrences
          (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
           effective_scheduled_on,effective_due_on,state,version)
        VALUES
          (${randomUUID()},'local',${created.recurrence.id},'2026-03-02',
           '2026-03-02','2026-03-02','2026-03-02','pending',1)
      `;
      const updatePreview = await series.previewRecurrenceSeriesUpdate({
        recurrenceId: created.recurrence.id,
        recurrenceVersion: created.recurrence.version,
        templateId: replacementTemplateId,
        templateVersion: 2,
        schedule: daily("2026-04-10"),
        effectiveFrom: "2026-04-10",
      });
      assert.equal(updatePreview.greatestOriginalScheduledOn, "2026-03-02");
      assert.equal(updatePreview.effectiveFrom, "2026-04-10");
      assert.equal(
        updatePreview.occurrences[0].originalScheduledOn,
        "2026-04-10",
      );
      const requestId = randomUUID();
      const updated = await series.updateRecurrenceSeries({
        recurrenceId: created.recurrence.id,
        requestId,
        recurrenceVersion: created.recurrence.version,
        templateId: replacementTemplateId,
        templateVersion: 2,
        schedule: daily("2026-04-10"),
        effectiveFrom: "2026-04-10",
        previewFingerprint: updatePreview.fingerprint,
      });
      assert.equal(updated.replayed, false);
      assert.equal(updated.recurrence.templateId, replacementTemplateId);
      assert.equal(updated.recurrence.version, 2);
      const replay = await series.updateRecurrenceSeries({
        recurrenceId: created.recurrence.id,
        requestId,
        recurrenceVersion: created.recurrence.version,
        templateId: replacementTemplateId,
        templateVersion: 2,
        schedule: daily("2026-04-10"),
        effectiveFrom: "2026-04-10",
        previewFingerprint: updatePreview.fingerprint,
      });
      assert.equal(replay.replayed, true);
      assert.equal(replay.receipt.requestId, requestId);
      await assert.rejects(
        () =>
          series.updateRecurrenceSeries({
            recurrenceId: created.recurrence.id,
            requestId,
            recurrenceVersion: created.recurrence.version,
            templateId,
            templateVersion: 1,
            schedule: daily("2026-04-10"),
            effectiveFrom: "2026-04-10",
            previewFingerprint: updatePreview.fingerprint,
          }),
        /request ID was reused with different inputs/,
      );
      assert.equal(
        (
          await sql`SELECT count(*)::int AS count FROM recurrence_occurrences WHERE recurrence_id=${created.recurrence.id}`
        )[0].count,
        1,
      );
      const events = await sql`
        SELECT event_type, occurrence_id, details->>'effectiveFrom' AS effective_from
        FROM recurrence_events WHERE recurrence_id=${created.recurrence.id}
        ORDER BY created_at, id
      `;
      assert.equal(events.at(-1).event_type, "recurrence_series_updated");
      assert.equal(events.at(-1).occurrence_id, null);
      assert.equal(events.at(-1).effective_from, "2026-04-10");
      series.restore();
    });
  },
);
