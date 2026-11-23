import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import {
  readRecurrenceProfileFromDatabase,
  serializeRecurrenceProfile,
} from "../scripts/m13-recurrence-profile.mjs";
import {
  buildRecurrenceBundle,
  restoreRecurrenceBundle,
} from "../scripts/m13-recurrence-portable.mjs";
import { withRecurrenceDatabase } from "./m13-recurrence-fixture.mjs";

function dateFrom(today, offset) {
  const day = new Date(today);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

async function produceActualSeries(sql, url, mode) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  try {
    const dal = await jiti.import("../lib/db/recurrence.ts");
    const series = await jiti.import("../lib/db/recurrence-series.ts");
    const today = new Date();
    const day = (offset) => dateFrom(today, offset);
    const targetProjectId = mode === "quest" ? randomUUID() : null;
    const initialTemplate = randomUUID();
    const nextTemplate = randomUUID();
    if (targetProjectId) {
      await sql`
      INSERT INTO projects
        (id,request_id,name,state,priority,target_start_date,target_end_date,created_at,updated_at,version)
      VALUES
        (${targetProjectId},${randomUUID()},'A rehearsal project','active',2,${day(0)},${day(21)},now(),now(),1)
      `;
      await sql`
        INSERT INTO quest_templates (id,request_id,title,created_at,updated_at)
        VALUES
          (${initialTemplate},${randomUUID()},'Original template',now(),now()),
          (${nextTemplate},${randomUUID()},'Replacement template',now(),now())
      `;
    } else {
      await sql`
        INSERT INTO project_templates (id,request_id,name,created_at,updated_at)
        VALUES
          (${initialTemplate},${randomUUID()},'Original template',now(),now()),
          (${nextTemplate},${randomUUID()},'Replacement template',now(),now())
      `;
      for (const templateId of [initialTemplate, nextTemplate]) {
        const [firstChild, secondChild] = [randomUUID(), randomUUID()]
          .sort()
          .reverse();
        await sql`
          INSERT INTO quest_templates (id,request_id,project_template_id,title,position,created_at,updated_at)
          VALUES
            (${firstChild},${randomUUID()},${templateId},'First child',0,now(),now()),
            (${secondChild},${randomUUID()},${templateId},'Second child',1,now(),now())
        `;
      }
    }
    const schedule = {
      timezone: "UTC",
      startDate: day(0),
      frequency: "daily",
      interval: 1,
      dueOffsetDays: 2,
    };
    const create = {
      mode,
      templateId: initialTemplate,
      templateVersion: 1,
      targetProjectId,
      targetProjectVersion: targetProjectId ? 1 : null,
      schedule,
    };
    const preview = await dal.previewRecurrence({
      ...create,
      evaluationDate: day(0),
    });
    const { recurrence } = await dal.createRecurrence({
      ...create,
      requestId: randomUUID(),
      previewFingerprint: preview.fingerprint,
    });
    const recurrenceId = recurrence.id;
    const key = (offset) => `${recurrenceId}:${day(offset)}`;
    function reviewed(datePreview) {
      return {
        requestId: randomUUID(),
        recurrenceId,
        recurrenceVersion: datePreview.recurrenceVersion,
        occurrenceKey: datePreview.occurrenceKey,
        occurrenceVersion: datePreview.occurrenceVersion,
        previewFingerprint: datePreview.fingerprint,
      };
    }
    async function materialize(offset) {
      const shown = await dal.previewRecurrenceMaterialization({
        recurrenceId,
        occurrenceKey: key(offset),
      });
      return dal.materializeRecurrenceOccurrence(reviewed(shown));
    }
    const first = await materialize(0);
    const reason = "The owner reviewed this fixture date.";
    const skip = await dal.previewRecurrenceOccurrenceAction({
      action: "skip",
      recurrenceId,
      occurrenceKey: key(1),
      reason,
    });
    await dal.skipRecurrenceOccurrence({ ...reviewed(skip), reason });
    const effectiveScheduledOn = day(10);
    const move = await dal.previewRecurrenceOccurrenceAction({
      action: "reschedule",
      recurrenceId,
      occurrenceKey: key(2),
      effectiveScheduledOn,
    });
    await dal.rescheduleRecurrenceOccurrence({
      ...reviewed(move),
      effectiveScheduledOn,
    });

    if (targetProjectId)
      await sql`UPDATE projects SET version=2, updated_at=now() WHERE id=${targetProjectId}`;
    const edit = {
      ...create,
      recurrenceId,
      recurrenceVersion: 1,
      templateId: nextTemplate,
      targetProjectVersion: targetProjectId ? 2 : null,
      schedule: { ...schedule, startDate: day(3), dueOffsetDays: 0 },
      effectiveFrom: day(3),
    };
    const edited = await series.previewRecurrenceSeriesUpdate(edit);
    await series.updateRecurrenceSeries({
      ...edit,
      requestId: randomUUID(),
      previewFingerprint: edited.fingerprint,
    });
    await materialize(2);
    await materialize(3);
    const questId = first.receipt.questIds[0];
    const itemId = randomUUID();
    await sql`
      INSERT INTO content_items (id,request_id,kind,title,body,status,captured_at,created_at,updated_at)
      VALUES (${itemId},${randomUUID()},'Note','Rehearsal source','Synthetic source body','active',now(),now(),now())
    `;
    await sql`INSERT INTO quest_library_items (quest_id,item_id) VALUES (${questId},${itemId})`;
    if (targetProjectId)
      await sql`INSERT INTO project_library_items (project_id,item_id) VALUES (${targetProjectId},${itemId})`;
    await sql`
      UPDATE quests SET source_item_id=${itemId},priority=1,
        target_start_date=${day(4)},target_end_date=${day(12)},version=version+1
      WHERE id=${questId}
    `;
    return { recurrenceId, questId, itemId };
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}

for (const mode of ["quest", "project"])
  test(
    `a real ${mode} series repin restores exact source bytes, links, dates, and receipts`,
    { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
    async () => {
      await withRecurrenceDatabase(
        "m13_recurrence_source",
        async ({ sql: source, url }) => {
          const created = await produceActualSeries(source, url, mode);
          const profile = await readRecurrenceProfileFromDatabase(
            source,
            created,
          );
          const profileText = serializeRecurrenceProfile(profile);
          const bundle = buildRecurrenceBundle(profile, {
            generatedAt: new Date().toISOString(),
          });
          const directory = await mkdtemp(
            join(tmpdir(), "momentum-m13-roundtrip-"),
          );
          try {
            await writeFile(
              join(directory, "manifest.json"),
              JSON.stringify(bundle.manifest),
            );
            await writeFile(
              join(directory, "recurrence-profile.json"),
              profileText,
            );
            await writeFile(
              join(directory, "records.jsonl"),
              bundle.recordsText,
            );
            await withRecurrenceDatabase(
              "momentum_m20_m13_roundtrip",
              async ({ sql, restoreSandbox, openRestoreSandbox }) => {
                const options = {
                  sandbox: restoreSandbox,
                  bundleDirectory: directory,
                };
                await assert.rejects(
                  restoreRecurrenceBundle({ ...options, sandbox: {} }),
                  /factory-issued disposable sandbox/,
                );
                await sql`CREATE TABLE unexpected_fixture_table (id int)`;
                await assert.rejects(
                  restoreRecurrenceBundle(options),
                  /exact disposable schema/,
                );
                await sql`DROP TABLE unexpected_fixture_table`;
                const unrelated = randomUUID();
                await sql`
                  INSERT INTO projects (id,request_id,name,created_at,updated_at)
                  VALUES (${unrelated},${randomUUID()},'An unrelated target record',now(),now())
                `;
                await assert.rejects(restoreRecurrenceBundle(options), {
                  code: "destination_not_empty",
                });
                await sql`DELETE FROM projects WHERE id=${unrelated}`;
                const duplicate = {
                  ...options,
                  sandbox: await openRestoreSandbox(),
                };
                const receipts = await Promise.all([
                  restoreRecurrenceBundle(options),
                  restoreRecurrenceBundle(duplicate),
                ]);
                assert.ok(receipts.every(({ restored }) => restored));
                assert.equal(
                  receipts.filter(({ mode }) => mode === "replay").length,
                  1,
                );
                const recovered = await readRecurrenceProfileFromDatabase(
                  sql,
                  created,
                );
                assert.deepEqual(recovered, profile);
                assert.equal(
                  serializeRecurrenceProfile(recovered),
                  profileText,
                );
                const [quest] = await sql`
            SELECT source_item_id,priority,target_start_date,target_end_date FROM quests WHERE id=${created.questId}
          `;
                assert.equal(quest.source_item_id, created.itemId);
                assert.equal(quest.priority, 1);
                assert.notEqual(quest.target_start_date, quest.target_end_date);
                assert.equal(
                  (await restoreRecurrenceBundle(options)).mode,
                  "replay",
                );
                await sql`UPDATE recurrences SET state='paused' WHERE id=${created.recurrenceId}`;
                await assert.rejects(restoreRecurrenceBundle(options), {
                  code: "destination_conflict",
                });
              },
              { runtimeMarker: false },
            );
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        },
      );
    },
  );
