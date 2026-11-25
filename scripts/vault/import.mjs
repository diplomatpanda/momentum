import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { assertRecoveryMigrations } from "../m20-selection.mjs";
import { applyReviewedPilot, bindPilotPlan } from "./pilot-apply.mjs";
import { materializePilotDestinations } from "./pilot-destinations.mjs";
import { reconcileReviewedPilot } from "./pilot-reconcile.mjs";
import { rollbackReviewedPilot } from "./pilot-rollback.mjs";
import { withReviewedPilot } from "./pilot-source.mjs";
import { lockVaultBatch, recordVaultApproval } from "./reviewed-authority.mjs";
import { importAssets } from "./import-runtime.mjs";

const sourceArgs = ["--snapshot", "--manifest", "--manifest-checksum"];
const commands = {
  preview: sourceArgs,
  approve: [...sourceArgs, "--confirm"],
  apply: sourceArgs,
  inspect: ["--batch"],
  reconcile: ["--batch"],
  accept: ["--batch", "--confirm"],
  rollback: ["--batch", "--confirm"],
  revoke: ["--batch", "--confirm"],
};

function parseArgs([verb, ...args]) {
  if (!Object.hasOwn(commands, verb))
    throw new Error("reviewed-import-command-required");
  const result = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (
      (!commands[verb].includes(key) &&
        !(key === "--acquisition" && commands[verb].includes("--snapshot"))) ||
      result.has(key) ||
      !value ||
      value.startsWith("--")
    )
      throw new Error("reviewed-import-invalid-arguments");
    result.set(key, value);
  }
  if (commands[verb].some((key) => !result.has(key)))
    throw new Error("reviewed-import-missing-arguments");
  return { verb, args: result };
}

async function revoke(sql, batchId, confirmation) {
  return sql.begin(async (tx) => {
    await lockVaultBatch(tx, batchId);
    const [review] =
      await tx`SELECT id, approval_checksum FROM import_scope_reviews
      WHERE batch_id = ${batchId} AND owner_key = 'local' FOR UPDATE`;
    if (!review || confirmation !== `REVOKE ${review.approval_checksum}`)
      throw new Error("reviewed-import-confirmation-required");
    await tx`INSERT INTO import_scope_revocations (scope_review_id)
      VALUES (${review.id}) ON CONFLICT DO NOTHING`;
    return { mode: "revoked", batchId };
  });
}

export async function runVaultImport(
  argv,
  { databaseUrl, fixture = false } = {},
) {
  const { verb, args } = parseArgs(argv);
  const acquisitionFile = args.get("--acquisition");
  if (
    commands[verb].includes("--snapshot") &&
    Boolean(acquisitionFile) === fixture
  )
    throw new Error("reviewed-import-verified-acquisition-required");
  if (verb !== "preview" && !databaseUrl)
    throw new Error("reviewed-import-explicit-database-required");
  if (
    fixture &&
    databaseUrl &&
    !/^\/momentum_m26_[a-z0-9_]+_[0-9a-f]{32}$/.test(
      new URL(databaseUrl).pathname,
    )
  )
    throw new Error("reviewed-import-disposable-database-required");
  const sql =
    verb === "preview"
      ? null
      : postgres(databaseUrl, {
          max: 1,
          connect_timeout: 5,
          prepare: false,
          onnotice: () => {},
        });
  try {
    if (sql) await assertRecoveryMigrations(sql);
    if (commands[verb].includes("--snapshot")) {
      return await withReviewedPilot(
        {
          snapshot: args.get("--snapshot"),
          manifestFile: args.get("--manifest"),
          manifestChecksum: args.get("--manifest-checksum"),
          acquisitionFile,
          // Preview, approval and application must use the same asset bound.
          maxAssetBytes: importAssets().assetMaxBytes(),
        },
        async (input) => {
          const plan =
            input.destinationPlan ??
            (await materializePilotDestinations(input));
          const scope = bindPilotPlan(input.scope, plan);
          if (verb === "preview")
            return {
              mode: "preview",
              batchId: scope.batch_id,
              planChecksum: scope.plan_checksum,
              manifestChecksum: scope.manifest_checksum,
              counts: plan.counts,
              unresolved: plan.entries.filter(
                (entry) => entry.decision === "unresolved",
              ).length,
              ...(input.destinationPlan
                ? {
                    destinations: plan.entries.map((entry) => ({
                      sequence: entry.sequence,
                      kind: entry.destinationKind,
                      id: entry.destinationId,
                      decision: entry.mapping.reuse ? "reuse" : entry.decision,
                    })),
                  }
                : {}),
            };
          if (verb === "approve") {
            const approval = await sql.begin((tx) =>
              recordVaultApproval(tx, scope, args.get("--confirm")),
            );
            return {
              mode: "approved",
              batchId: scope.batch_id,
              approvalChecksum: approval.approval_checksum,
            };
          }
          return applyReviewedPilot(sql, input.scope, plan, input.snapshot);
        },
      );
    }
    const batchId = args.get("--batch");
    const confirmation = args.get("--confirm");
    if (verb === "revoke") return await revoke(sql, batchId, confirmation);
    if (verb === "rollback")
      return await rollbackReviewedPilot(sql, batchId, confirmation);
    return await reconcileReviewedPilot(sql, batchId, confirmation, {
      inspect: verb === "inspect",
    });
  } finally {
    await sql?.end({ timeout: 5 });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const result = await runVaultImport(process.argv.slice(2), {
      databaseUrl: process.env.DATABASE_URL,
    });
    console.log(JSON.stringify(result));
    if (result.mode === "needs-review") process.exitCode = 2;
  } catch (error) {
    const code = /^reviewed-import-[a-z-]+$/.test(error?.message)
      ? error.message
      : "reviewed-import-blocked";
    console.error(JSON.stringify({ error: code }));
    process.exitCode = 1;
  }
}
