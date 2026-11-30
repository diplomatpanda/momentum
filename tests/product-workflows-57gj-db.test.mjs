import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

function currentWeekStart() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value]),
  );
  const date = new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - day + 1);
  return date.toISOString().slice(0, 10);
}

test(
  "57g-j server projections preserve real counts and redact workspace values",
  { skip: !enabled, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "product_workflows_57gj",
      async ({ sql, url }) => {
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          interopDefault: true,
          moduleCache: false,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const workflows = await jiti.import("../lib/db/product-workflows.ts");
        const client = await jiti.import("../lib/db/client.ts");
        try {
          const weekStart = currentWeekStart();
          const questId = randomUUID();
          const privateTitle = `Private source title ${questId}`;
          await sql`INSERT INTO weekly_weeks (owner_key, week_start, version)
          VALUES ('local', ${weekStart}, 1)`;
          await sql`INSERT INTO quests
          (id, owner_key, request_id, title, notes, status, created_at, updated_at)
          VALUES (${questId}, 'local', ${randomUUID()}, ${privateTitle},
            'Private person and source details', 'ready', now(), now())`;
          await sql`INSERT INTO weekly_quest_memberships
          (owner_key, week_start, quest_id, position)
          VALUES ('local', ${weekStart}, ${questId}, 0)`;
          await sql`INSERT INTO product_workflows
          (id, owner_key, workflow_kind, request_id, status, payload)
          VALUES (${randomUUID()}, 'local', 'outcomes', ${randomUUID()}, 'recorded',
            ${sql.json({ useForAuto: true })})`;

          await sql`INSERT INTO verified_backup_receipts(id,request_id,backup_label,checksum_sha256,captured_at,included,verified,verifier,verified_at)
        VALUES(${randomUUID()},${randomUUID()},'Drill',${"a".repeat(64)},now(),${sql.json({ content_item: 3, attachment: "private path", unrelatedMetadata: 17 })},true,'momentum-bundle-verifier/1',now())`;
          assert.deepEqual((await workflows.verifiedBackups())[0].included, {
            content_item: 3,
          });
          const presentation = await workflows.presentationData();
          assert.deepEqual(presentation.navigation, [
            { href: "#this-week", label: "Hideout" },
            { href: "#tasks", label: "Tasks" },
            { href: "#library", label: "Library" },
            { href: "#review", label: "Review" },
          ]);
          assert.deepEqual(
            presentation.sections.filter((s) => s.key === "this-week"),
            [
              {
                key: "this-week",
                label: "This Week",
                statuses: [{ status: "ready", count: 1 }],
              },
            ],
          );
          const serialized = JSON.stringify(presentation);
          assert.doesNotMatch(serialized, new RegExp(questId));
          assert.doesNotMatch(
            serialized,
            /Private source title|Private person/,
          );

          const outcomes = await workflows.outcomeSummary();
          assert.equal(outcomes.autoOptIn, true);
          assert.deepEqual([...outcomes.summary], []);
        } finally {
          const db = client.getDb?.();
          if (db?.sql) await db.sql.end({ timeout: 5 });
          if (previous === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);
