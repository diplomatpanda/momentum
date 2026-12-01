import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import test from "node:test";

test(
  "0064 upgrades a 0033/0063 database in place and admits the current live scope",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 60_000 },
  async (t) => {
    const { createDisposableDatabase } =
      await import("./disposable-database.mjs");
    const database = await createDisposableDatabase("momentum_scope_compat", {
      migrate: false,
    });
    try {
      const { sql } = database;
      await sql`CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
      const migrationsDir = join(process.cwd(), "migrations");
      const files = (await readdir(migrationsDir))
        .filter(
          (file) =>
            file.endsWith(".sql") &&
            file < "0064_m17_live_scope_compatibility.sql",
        )
        .sort();
      for (const file of files) {
        await sql.begin(async (tx) => {
          await tx.unsafe(await readFile(join(migrationsDir, file), "utf8"));
          await tx`INSERT INTO schema_migrations (id) VALUES (${file.slice(0, -4)})`;
        });
      }
      const [before] = await sql`
        SELECT p.oid::int AS oid
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='m17_movement_scope_valid'
          AND pg_get_function_identity_arguments(p.oid)='value jsonb, expected_kind text'
      `;
      assert.ok(
        before,
        "0033 function should exist before the compatibility migration",
      );
      await sql.unsafe(
        await readFile(
          join(migrationsDir, "0064_m17_live_scope_compatibility.sql"),
          "utf8",
        ),
      );
      const [after] = await sql`
        SELECT p.oid::int AS oid
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='m17_movement_scope_valid'
          AND pg_get_function_identity_arguments(p.oid)='value jsonb, expected_kind text'
      `;
      assert.equal(
        after.oid,
        before.oid,
        "0064 must preserve the checked function OID",
      );
      // Simulate a database that already applied the old unqualified 0064
      // body before the repair migration was introduced.
      await sql.unsafe(`
        DO $$
        DECLARE definition TEXT;
        BEGIN
          SELECT pg_get_functiondef(p.oid)
            INTO definition
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = 'm17_movement_scope_valid'
            AND pg_get_function_identity_arguments(p.oid) = 'value jsonb, expected_kind text';
          EXECUTE replace(
            definition,
            'RETURN public.m17_movement_scope_valid_legacy(',
            'RETURN m17_movement_scope_valid_legacy('
          );
        END;
        $$;
      `);

      const laterFiles = (await readdir(migrationsDir))
        .filter(
          (file) =>
            file.endsWith(".sql") &&
            file > "0064_m17_live_scope_compatibility.sql" &&
            file <= "0072_scratch_task_receipt_provenance.sql",
        )
        .sort();
      for (const file of laterFiles) {
        await sql.begin(async (tx) => {
          await tx.unsafe(await readFile(join(migrationsDir, file), "utf8"));
          await tx`INSERT INTO schema_migrations (id) VALUES (${file.slice(0, -4)})`;
        });
      }
      const [repaired] = await sql`
        SELECT pg_get_functiondef(p.oid) AS definition
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'm17_movement_scope_valid'
          AND pg_get_function_identity_arguments(p.oid) = 'value jsonb, expected_kind text'
      `;
      assert.match(
        repaired.definition,
        /RETURN public\.m17_movement_scope_valid_legacy\(/,
        "0070 must qualify the legacy predicate call",
      );

      const sourceId = randomUUID();
      const scope = {
        kind: "assistant_guide_live",
        goal: "Read the selected note.",
        questTitle: "Movement guide",
        questNotes: null,
        items: [],
        capabilityIds: ["read_library", "write_draft"],
        guideSources: [
          {
            kind: "library",
            id: sourceId,
            version: 1,
            checksum: "a".repeat(64),
            title: "Selected note",
            body: "A vetted note.",
            href: `/library/${sourceId}`,
            updatedAt: "2026-11-30T20:00:00.000Z",
          },
        ],
        movement: { agentVersion: 1, destination: "opencode", target: null },
        workflowPrompt: {
          key: "movement-guide",
          body: "Use only the selected context. {{question}}",
          version: 1,
          updatedAt: null,
          source: "owner",
          companionId: null,
        },
      };
      await sql`SET search_path TO ''`;
      const [valid] = await sql`
        SELECT public.m17_movement_scope_valid(${JSON.stringify(scope)}::text::jsonb, 'assistant_guide_live') AS valid
      `;
      assert.equal(valid.valid, true);
      await sql`
        INSERT INTO public.assistant_requests
          (id, request_id, kind, question, scope, fingerprint, destination)
        VALUES
          (${randomUUID()}, ${randomUUID()}, 'guide_live', ${scope.goal},
           ${JSON.stringify(scope)}::text::jsonb, ${"b".repeat(64)}, 'opencode')
      `;

      const pgDump = spawnSync("pg_dump", ["--version"], {
        encoding: "utf8",
        windowsHide: true,
      });
      const pgRestore = spawnSync("pg_restore", ["--version"], {
        encoding: "utf8",
        windowsHide: true,
      });
      if (pgDump.status !== 0 || pgRestore.status !== 0) {
        t.diagnostic(
          "pg_dump/pg_restore unavailable; logical restore check skipped",
        );
        return;
      }
      const dumpPath = join(tmpdir(), `momentum-scope-${database.name}.dump`);
      const restoreName = `${database.name}_restore`;
      let restored;
      try {
        const dump = spawnSync(
          "pg_dump",
          [
            "--format=custom",
            "--no-owner",
            "--no-privileges",
            "--dbname",
            database.url,
            "--file",
            dumpPath,
          ],
          { encoding: "utf8", windowsHide: true },
        );
        assert.equal(dump.status, 0, dump.stderr || "pg_dump failed");
        await database.admin.unsafe(`CREATE DATABASE "${restoreName}"`);
        const restore = spawnSync(
          "pg_restore",
          [
            "--exit-on-error",
            "--no-owner",
            "--no-privileges",
            "--dbname",
            new URL(`/${restoreName}`, database.url).href,
            dumpPath,
          ],
          { encoding: "utf8", windowsHide: true },
        );
        assert.equal(
          restore.status,
          0,
          restore.stderr || "pg_restore failed for latest schema",
        );
        restored = postgres(new URL(`/${restoreName}`, database.url).href, {
          max: 1,
          prepare: false,
        });
        const [record] = await restored`
          SELECT scope, kind, destination
          FROM public.assistant_requests
          WHERE fingerprint = ${"b".repeat(64)}
        `;
        assert.deepEqual(JSON.parse(record.scope), scope);
        assert.equal(record.kind, "guide_live");
        assert.equal(record.destination, "opencode");
      } finally {
        await restored?.end({ timeout: 5 }).catch(() => {});
        await database.admin
          .unsafe(`DROP DATABASE IF EXISTS "${restoreName}" WITH (FORCE)`)
          .catch(() => {});
        await rm(dumpPath, { force: true });
      }
    } finally {
      await database.close();
    }
  },
);
