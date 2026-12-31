import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { seedMovementReviewArchive } from "../tests/movement-review-archive-fixture.mjs";

const integration = process.argv.includes("--integration");
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(MOMENTUM_.*|BASE_URL|DATABASE_URL)$/i.test(key),
  ),
);

function node(args, overrides) {
  execFileSync(process.execPath, args, {
    // Fixtures use different Jiti interop modes for the same TypeScript modules.
    // Keep one test process's generated modules out of the next test's cache.
    env: { ...env, ...overrides, JITI_FS_CACHE: "0" },
    stdio: "inherit",
  });
}

function npm(...args) {
  node([process.env.npm_execpath, ...args]);
}

async function withMockWorker(sql, fixtureEnv, check) {
  const worker = spawn(process.execPath, ["worker-dist/worker/main.js"], {
    env: { ...env, ...fixtureEnv },
    stdio: "inherit",
  });
  const closed = once(worker, "close");
  try {
    const deadline = Date.now() + 15_000;
    while (true) {
      const [heartbeat] = await sql`SELECT id FROM worker_heartbeat WHERE id=1`;
      if (heartbeat) break;
      assert.ok(
        worker.exitCode === null && Date.now() < deadline,
        "The fixture worker did not start.",
      );
      await wait(100);
    }
    check();
  } finally {
    worker.kill();
    await closed;
  }
}

async function integrationChecks() {
  assert.ok(
    env.TEST_DATABASE_URL,
    "Set TEST_DATABASE_URL to a disposable PostgreSQL 17 server with database creation privileges.",
  );
  const browser = await chromium.launch();
  await browser.close();

  const { createDisposableDatabase } =
    await import("../tests/disposable-database.mjs");
  const database = await createDisposableDatabase("momentum_verify");
  const { sql, url } = database;
  let assetRoot;
  try {
    const [version] = await sql`SHOW server_version_num`;
    assert.equal(Math.floor(Number(version.server_version_num) / 10000), 17);
    npm("run", "build");
    npm("run", "test:storage");
    node(
      [
        "--experimental-strip-types",
        "--test-concurrency=2",
        "--test",
        "tests/project-hierarchy.test.mjs",
        "tests/assignment-eligibility.test.mjs",
        "tests/assignment-outcome-opt-in-db.test.mjs",
        "tests/catalogue-31-33-db.test.mjs",
        "tests/movement-sources-db.test.mjs",
        "tests/movement-briefing-scope-db.test.mjs",
        "tests/coordinator-task-focus-db.test.mjs",
        "tests/m17-live-scope-compatibility.test.mjs",
        "tests/native-source-migration.test.mjs",
        "tests/offline-mutations-db.test.mjs",
        "tests/offline-feed-db.test.mjs",
        "tests/m28-image-storage.integration.test.mjs",
        "tests/product-workflows-57af-db.test.mjs",
        "tests/product-workflows-57gj-db.test.mjs",
        "tests/product-workflows-57h-db.test.mjs",
        "tests/verified-backup-receipt.test.mjs",
        "tests/workflow-prompt-history-db.test.mjs",
        "tests/weekly-work-context.test.mjs",
        "tests/weekly-note-review-db.test.mjs",
        "tests/weekly-rollover.test.mjs",
        "tests/hq-migration-db.test.mjs",
        "tests/hq-graph-db.test.mjs",
        "tests/hq-rollback-safety.test.mjs",
      ],
      {
        TEST_DATABASE_URL: url,
        HQ_TEST_DATABASE_URL: url,
        HQ_GRAPH_TEST_DATABASE_URL: url,
      },
    );
    npm("run", "test:movement");
    npm("run", "test:worker");
    node(["--test", "tests/archive-retention-purge.test.mjs"]);
    node(["--test", "tests/task-archive-retention-purge.test.mjs"]);
    node(["--test", "tests/m20-movement-review-recovery.test.mjs"], {
      MOMENTUM_M20_FIXTURE_SERVICE: "1",
    });
    node([
      "--experimental-strip-types",
      "--test",
      "tests/movement-review-purge.test.mjs",
      "tests/movement-review-schema.test.mjs",
      "tests/movement-review-assistant-db.test.mjs",
    ]);
    node([
      "--test",
      "tests/vault-reviewed-authority-db.test.mjs",
      "tests/m26-canonical-apply.test.mjs",
      "tests/m26-attachment-apply.test.mjs",
      "tests/m26-workspace-apply.test.mjs",
      "tests/m26-rollback-admission.test.mjs",
      "tests/m26-rollback-relation.test.mjs",
      "tests/m26-rollback-workspace.test.mjs",
      "tests/m20-accepted-import-recovery.test.mjs",
      "tests/m20-accepted-import-profile-db.test.mjs",
      "tests/m26-reviewed-pilot-db.test.mjs",
      "tests/m26-core-family-db.test.mjs",
    ]);

    assetRoot = await mkdtemp(join(tmpdir(), "momentum-verify-assets-"));
    await seedMovementReviewArchive(assetRoot);
    const browserEnv = {
      DATABASE_URL: url,
      TEST_DATABASE_URL: url,
      MOMENTUM_ASSET_ROOT: assetRoot,
      MOMENTUM_REVIEW_SOURCE_FIXTURE: "1",
      M13_RECURRENCE_LIVE: "1",
      MOMENTUM_M23_GENERATED_SCHEMA_TEST: "1",
      MOMENTUM_FOLLOW_UP_TIME_ZONE: "America/New_York",
      MOMENTUM_OPENCODE_MODEL: "",
      MOMENTUM_WORKSTATION_RUNNER_ID: "",
    };
    const playwright = ["node_modules/@playwright/test/cli.js", "test"];
    await sql`UPDATE agents SET enabled=true WHERE template_id='scout'`;
    await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled)
      SELECT id, grant_id, true FROM agents CROSS JOIN unnest(ARRAY['read_library','write_draft']) AS grant_id
      WHERE template_id='scout' ON CONFLICT (agent_id,capability_id) DO UPDATE SET enabled=true`;
    node(
      [...playwright, "tests/queue-admission.spec.ts", "--project=desktop"],
      {
        ...browserEnv,
        MOMENTUM_QUEUE_TEST: "1",
      },
    );
    await sql`DELETE FROM worker_heartbeat WHERE id=1`;
    console.log(
      "The browser suite skips screenshot capture and live harness checks. Worker and queue checks run separately.",
    );
    node([...playwright, "--workers=1"], browserEnv);
    // Preflight admission is exercised against a synthetic Generalist
    // heartbeat written by the test itself. It must not depend on the mock
    // worker or a live OpenCode Go service.
    node(
      [...playwright, "tests/preflight-api.spec.ts", "--project=desktop"],
      browserEnv,
    );
    await sql`DELETE FROM worker_heartbeat WHERE id=1`;
    await withMockWorker(sql, browserEnv, () => {
      node(
        [
          ...playwright,
          "tests/m17-movement.spec.ts",
          "tests/m25-guide-people.spec.ts",
          "--workers=1",
        ],
        {
          ...browserEnv,
          MOMENTUM_WORKER_TEST: "1",
        },
      );
    });
  } finally {
    try {
      await database.close();
    } finally {
      if (assetRoot) await rm(assetRoot, { recursive: true });
    }
  }
}

try {
  if (integration) {
    await integrationChecks();
  } else {
    for (const check of [
      "format:check",
      "lint",
      "typecheck",
      "test:adapters",
      "test:relay",
      "test:previews",
      "test:assets",
    ]) {
      npm("run", check);
    }
    node([
      "--test",
      "tests/offline-owner-actions.test.mjs",
      "tests/catalogue-31-33-contract.test.mjs",
      "tests/product-workflows-contract.test.mjs",
      "tests/product-workflows-57gh-contract.test.mjs",
      "tests/ux-catalogue-45-50.test.mjs",
      "tests/workflow-prompt-template.test.mjs",
      "tests/vault-preflight.test.mjs",
      "tests/m24-embed-manifest.test.mjs",
      "tests/vault-inventory.test.mjs",
      "tests/vault-dry-run.test.mjs",
      "tests/vault-pilot-preview.test.mjs",
      "tests/vault-pilot-destinations.test.mjs",
      "tests/vault-split-pilot.test.mjs",
      "tests/vault-core-family-plan.test.mjs",
      "tests/vault-family-inventory.test.mjs",
      "tests/vault-archive-store.test.mjs",
      "tests/vault-archive-api.test.mjs",
      "tests/vault-reviewed-plan.test.mjs",
      "tests/vault-reviewed-authority.test.mjs",
      "tests/m26-review-mapping.test.mjs",
      "tests/m26-people-mapping.test.mjs",
      "tests/m25-follow-up-transition.test.mjs",
      "tests/m25-people-profile.test.mjs",
      "tests/m23-collection-recovery.test.mjs",
      "tests/habit-portable-contract.test.mjs",
      "tests/habit-selected-recovery-contract.test.mjs",
      "tests/hq-recovery-contract.test.mjs",
      "tests/m20-export.test.mjs",
      "tests/m20-owner-export-container.test.mjs",
      "tests/m13-recurrence-profile.test.mjs",
      "tests/m17-live-movement.test.mjs",
      "tests/performance-benchmark.mjs",
    ]);
    node([
      "--experimental-strip-types",
      "--test",
      "tests/m25-guide-people-policy.test.mjs",
      "tests/m25-guide-people-live.test.mjs",
      "tests/library-text.test.mjs",
      "tests/library-note.test.mjs",
      "tests/hq-preview.test.mjs",
      "tests/hq-scope.test.mjs",
      "tests/vault-verified-source.test.mjs",
      "tests/hq-migration.test.mjs",
      "tests/hq-graph.test.mjs",
      "tests/hq-recovery-contract.test.mjs",
      "tests/weekly-note-review-contract.test.mjs",
      "tests/workspace-maintenance.test.mjs",
      "tests/movement-review-import.test.mjs",
      "tests/movement-review-reader.test.mjs",
      "tests/movement-review-assistant-contract.test.mjs",
    ]);
    console.log(
      "Skipped database, production web build, and browser checks. Run npm run verify:integration for those checks.",
    );
  }
  console.log(
    integration ? "Integration verification passed." : "Verification passed.",
  );
} catch (error) {
  if (typeof error.status !== "number") console.error(error.message);
  process.exitCode = 1;
}
