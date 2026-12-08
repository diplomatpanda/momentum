import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildRestorePlan } from "../scripts/m20-restore.mjs";
import { readRecoveryGraph } from "../scripts/m20-selection-contract.mjs";
import { recoveryRegistry } from "../scripts/m20-selection.mjs";
import {
  RECURRING_TASK_SCHEMA_VERSION,
  canonicalJson,
  makeRecords,
  manifestFor,
  sha256,
  validateCanonicalRows,
} from "../scripts/m20-export.mjs";

const id = (suffix) => `00000000-0000-4000-8000-0000000000${suffix}`;
const timestamp = "2026-12-08T00:00:00.000000Z";

function fixture() {
  return {
    generatedAt: timestamp,
    projects: [{
      id: id("01"), requestId: id("02"), name: "Garden", description: "",
      state: "active", archivedFromState: null, lastDecision: "", nextAction: "",
      checkpointAt: null, createdAt: timestamp, updatedAt: timestamp, version: 1,
    }],
    contentItems: [],
    milestones: [],
    quests: [],
    prerequisites: [],
    sourceLinks: [],
    projectEvents: [],
    companions: [],
    attempts: [],
    runEvents: [],
    artifacts: [],
    attachments: [],
    habits: [],
    habitCheckIns: [],
    questGroups: [{
      id: id("03"), requestId: id("04"), projectId: id("01"),
      title: "Garden chores", notes: "", legacyRootTaskId: null,
      createdAt: timestamp, updatedAt: timestamp, version: 1,
    }],
    recurringTasks: [{
      id: id("05"), requestId: id("06"), title: "Water seedlings",
      projectId: id("01"), questGroupId: id("03"), legacyRecurrenceId: null,
      legacyTemplateId: null, legacyTemplateVersion: null, timezone: "UTC",
      startDate: "2026-12-08", endDate: null, frequency: "monthly",
      scheduleInterval: 1, weekdays: [], monthDay: 17, dueOffsetDays: 0,
      state: "needs_doing", archivedFromState: null, archivedAt: null,
      lastSatisfiedOn: null, version: 2, createdAt: timestamp, updatedAt: timestamp,
    }],
    recurringTaskOccurrences: [{
      id: id("07"), recurringTaskId: id("05"), occurrenceKey: "2026-12-17",
      scheduledOn: "2026-12-17", dueOn: "2026-12-17", state: "needs_doing",
      completedAt: null, version: 1, createdAt: timestamp, updatedAt: timestamp,
    }],
  };
}

test("portable recurring tasks preserve linked quest groups and numeric monthly schedules", async () => {
  const source = fixture();
  const rows = makeRecords(source, { schemaVersion: RECURRING_TASK_SCHEMA_VERSION });
  const recordBytes = Buffer.from(`${rows.map(canonicalJson).join("\n")}\n`);
  const manifest = manifestFor(source, rows, sha256(recordBytes), {
    schemaVersion: RECURRING_TASK_SCHEMA_VERSION,
  });
  const validated = validateCanonicalRows(rows, manifest);
  assert.equal(validated.counts.quest_group, 1);
  assert.equal(rows.find((row) => row.type === "recurring_task").record.monthDay, 17);

  const root = await mkdtemp(join(tmpdir(), "momentum-recurring-portable-"));
  try {
    await mkdir(join(root, "attachments"));
    await writeFile(join(root, "records.jsonl"), recordBytes);
    await writeFile(join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const plan = await buildRestorePlan(root);
    const order = plan.orderedRows.map((row) => row.type);
    assert.ok(order.indexOf("project") < order.indexOf("quest_group"));
    assert.ok(order.indexOf("quest_group") < order.indexOf("recurring_task"));
    assert.ok(order.indexOf("recurring_task") < order.indexOf("recurring_task_occurrence"));
    assert.equal(plan.recurringTasks, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("selected recurring-task recovery ignores informational legacy recurrence ids", async () => {
  const recurringTaskId = id("15");
  const occurrenceId = id("16");
  const rows = {
    recurring_tasks: [{
      id: recurringTaskId, owner_key: "local", request_id: id("17"),
      title: "Migrated routine", project_id: null, quest_group_id: null,
      legacy_recurrence_id: id("18"), legacy_template_id: null,
      legacy_template_version: null, timezone: "UTC", start_date: "2026-12-08",
      end_date: null, frequency: "daily", schedule_interval: 1, weekdays: [],
      month_day: null, due_offset_days: 0, state: "waiting_to_schedule",
      archived_from_state: null, archived_at: null, last_satisfied_on: null,
      version: 1, created_at: timestamp, updated_at: timestamp,
    }],
    recurring_task_occurrences: [{
      id: occurrenceId, owner_key: "local", recurring_task_id: recurringTaskId,
      occurrence_key: "2026-12-08", scheduled_on: "2026-12-08", due_on: "2026-12-08",
      state: "complete", completed_at: timestamp, version: 1,
      created_at: timestamp, updated_at: timestamp,
    }],
  };
  const tx = {
    async unsafe(query) {
      const match = query.match(/FROM public\."([a-z_]+)"/i);
      if (!match) throw new Error("test query did not identify a table");
      const table = match[1];
      if (table === "recurrences")
        throw new Error("informational legacy recurrence id was followed");
      return (rows[table] ?? []).map((data) => ({ data }));
    },
  };
  const registry = await recoveryRegistry({ includeRecurringTasks: true });
  const records = await readRecoveryGraph(tx, registry, {
    version: 1, recurringTaskIds: [recurringTaskId],
  });
  assert.deepEqual(
    records.map(({ type }) => type).sort(),
    ["recurring_tasks", "recurring_task_occurrences"].sort(),
  );
});
