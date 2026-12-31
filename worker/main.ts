import { createWorker } from "./engine";
import { purgeMovementReviewInTransaction } from "../lib/movement-review-purge";
import { purgeArchivedLibraryInTransaction } from "../lib/archive-retention-purge";
import { purgeArchivedTasksInTransaction } from "../lib/task-archive-retention-purge";
import { rolloverInTransaction } from "../lib/db/weekly-rollover";
import { currentWorkspaceWeek } from "../lib/weekly-shortlist";
import {
  OPENCODE_GO_HARNESS,
  OPENCODE_GO_MODEL,
  OPENCODE_HARNESS,
} from "../lib/harness";
import { processWorkspaceAssistantQueue } from "./workspace-assistant";

const databaseUrl = process.env.DATABASE_URL?.trim() || "";
const healthOnly = process.argv.includes("--health");
const requireOpenCode = process.argv.includes("--require-opencode");
const archiveRetentionDryRun = process.argv.includes(
  "--archive-retention-dry-run",
);
const taskArchiveRetentionDryRun = process.argv.includes(
  "--task-archive-retention-dry-run",
);
const requiredRunner =
  process.env.MOMENTUM_OPENCODE_MODEL?.trim() === OPENCODE_GO_MODEL
    ? OPENCODE_GO_HARNESS.id
    : OPENCODE_HARNESS.id;

async function health() {
  if (!databaseUrl) process.exitCode = 1;
  if (!databaseUrl) return;
  const worker = createWorker(databaseUrl);
  try {
    const rows = await worker.sql<{ checked_at: string }[]>`
      SELECT checked_at FROM worker_heartbeat
      WHERE id = 1 AND checked_at > now() - interval '12 seconds'
        AND (NOT ${requireOpenCode} OR harnesses @> ${worker.sql.json([{ id: requiredRunner, available: true }])})
    `;
    process.exitCode = rows.length ? 0 : 1;
  } catch {
    process.exitCode = 1;
  } finally {
    await worker.sql.end({ timeout: 2 }).catch(() => undefined);
  }
}

async function run() {
  if (healthOnly) return health();
  if (!databaseUrl) throw new Error("DATABASE_URL is required for the worker");
  const worker = createWorker(databaseUrl);
  if (archiveRetentionDryRun || taskArchiveRetentionDryRun) {
    try {
      if (archiveRetentionDryRun) {
        const result = await worker.sql.begin((tx) =>
          purgeArchivedLibraryInTransaction(tx, { dryRun: true }),
        );
        console.log(
          JSON.stringify({ job: "library-archive-retention", ...result }),
        );
      }
      if (taskArchiveRetentionDryRun) {
        const result = await worker.sql.begin((tx) =>
          purgeArchivedTasksInTransaction(tx, { dryRun: true }),
        );
        console.log(
          JSON.stringify({ job: "task-archive-retention", ...result }),
        );
      }
    } finally {
      await worker.sql.end({ timeout: 5 }).catch(() => undefined);
    }
    return;
  }
  const stopping = new AbortController();
  const stop = () => {
    stopping.abort();
  };
  const purgeEnabled = process.env.MOMENTUM_ENABLE_REVIEW_PURGE === "1";
  const archiveRetentionEnabled =
    process.env.MOMENTUM_ENABLE_LIBRARY_ARCHIVE_PURGE === "1";
  const taskArchiveRetentionEnabled =
    process.env.MOMENTUM_ENABLE_TASK_ARCHIVE_PURGE === "1";
  function maintenanceFailure(
    job: string,
    operationId: string,
    cause: unknown,
    retryAt: number,
  ) {
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? String(cause.code)
        : "";
    const category = /^[0-9A-Z]{5}$/.test(code)
      ? "database-" + code
      : cause instanceof TypeError
        ? "type-error"
        : "operation-error";
    console.error(
      JSON.stringify({
        job,
        operationId,
        category,
        retryAt: new Date(retryAt).toISOString(),
      }),
    );
  }
  let rolloverRunning: Promise<void> | null = null;
  const rollover = () => {
    if (rolloverRunning || stopping.signal.aborted) return;
    const operationId = crypto.randomUUID();
    rolloverRunning = worker.sql
      .begin((tx) => rolloverInTransaction(tx, currentWorkspaceWeek()))
      .then(() => undefined)
      .catch((cause) =>
        maintenanceFailure(
          "weekly-rollover",
          operationId,
          cause,
          Date.now() + 60000,
        ),
      )
      .finally(() => {
        rolloverRunning = null;
      });
  };
  const rolloverTimer = setInterval(rollover, 60_000);
  rollover();
  let nextReviewSweep = 0;
  let nextArchiveRetentionSweep = 0;
  let nextTaskArchiveRetentionSweep = 0;
  let workspaceAssistantRunning: Promise<void> | null = null;
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    while (!stopping.signal.aborted) {
      await worker.runOnce(stopping.signal);
      if (!workspaceAssistantRunning) {
        workspaceAssistantRunning = processWorkspaceAssistantQueue(
          worker.sql,
          worker.registry,
          stopping.signal,
        )
          .then(() => undefined)
          .catch(() => undefined)
          .finally(() => {
            workspaceAssistantRunning = null;
          });
      }
      if (
        purgeEnabled &&
        !stopping.signal.aborted &&
        Date.now() >= nextReviewSweep
      ) {
        nextReviewSweep = Date.now() + 60 * 60 * 1000;
        try {
          await worker.sql.begin((tx) => purgeMovementReviewInTransaction(tx));
        } catch (cause) {
          maintenanceFailure(
            "review-retention",
            crypto.randomUUID(),
            cause,
            nextReviewSweep,
          );
        }
      }
      if (
        archiveRetentionEnabled &&
        !stopping.signal.aborted &&
        Date.now() >= nextArchiveRetentionSweep
      ) {
        nextArchiveRetentionSweep = Date.now() + 24 * 60 * 60 * 1000;
        const operationId = crypto.randomUUID();
        try {
          const result = await worker.sql.begin((tx) =>
            purgeArchivedLibraryInTransaction(tx),
          );
          console.log(
            JSON.stringify({
              job: "library-archive-retention",
              operationId,
              ...result,
            }),
          );
        } catch (cause) {
          maintenanceFailure(
            "library-archive-retention",
            operationId,
            cause,
            nextArchiveRetentionSweep,
          );
        }
      }
      if (
        taskArchiveRetentionEnabled &&
        !stopping.signal.aborted &&
        Date.now() >= nextTaskArchiveRetentionSweep
      ) {
        nextTaskArchiveRetentionSweep = Date.now() + 24 * 60 * 60 * 1000;
        const operationId = crypto.randomUUID();
        try {
          const result = await worker.sql.begin((tx) =>
            purgeArchivedTasksInTransaction(tx),
          );
          console.log(
            JSON.stringify({
              job: "task-archive-retention",
              operationId,
              ...result,
            }),
          );
        } catch (cause) {
          maintenanceFailure(
            "task-archive-retention",
            operationId,
            cause,
            nextTaskArchiveRetentionSweep,
          );
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    clearInterval(rolloverTimer);
    stopping.abort();
    if (workspaceAssistantRunning) await workspaceAssistantRunning;
    if (rolloverRunning) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          rolloverRunning,
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, 5000);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    }
    await worker.sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
