import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import postgres from "postgres";
import {
  approveHqMigrationPlan,
  applyHqMigrationDecisions,
  applyHqMigration,
  buildHqMigrationPlan,
  rollbackHqMigration,
} from "./hq-apply.mjs";
import {
  HQ_GRAPH_MIGRATION_FORMAT,
  buildHqGraphMigrationPlan,
  approveHqGraphMigrationPlan,
  rehearseHqGraphMigration,
  applyHqGraphMigration,
  rollbackHqGraphMigration,
} from "./hq-graph.mjs";

const families = [
  "areas",
  "projects",
  "tasks",
  "questGroups",
  "notes",
  "reviews",
];
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function scopePreview(preview, keys) {
  if (
    !Array.isArray(keys) ||
    keys.length === 0 ||
    keys.some(
      (selector) =>
        (typeof selector !== "string" && !selector?.key) ||
        (typeof selector !== "string" &&
          (typeof selector.key !== "string" ||
            (selector.occurrence !== undefined &&
              typeof selector.occurrence !== "string" &&
              (typeof selector.occurrence !== "object" ||
                selector.occurrence === null)))),
    )
  )
    throw new Error(
      "Provide an array of source keys or occurrence selectors ({key, line|occurrencePosition|occurrenceLocator}).",
    );
  const rowsByKey = new Map();
  for (const family of families) {
    for (const row of preview[family] ?? []) {
      const rows = rowsByKey.get(row.key) ?? [];
      rows.push(row);
      rowsByKey.set(row.key, rows);
    }
  }
  const selected = new Set();
  const resolveRow = (selector) => {
    const key = typeof selector === "string" ? selector : selector.key;
    const rows = rowsByKey.get(key) ?? [];
    if (!rows.length)
      throw new Error(
        "A selected source or its dependency is missing from the preview.",
      );
    if (rows.length === 1) return rows[0];
    const occurrence =
      typeof selector === "string"
        ? undefined
        : (selector.occurrence ?? selector);
    if (occurrence === undefined)
      throw new Error(
        "An ambiguous source key needs an occurrence-specific decision.",
      );
    const candidates = rows.filter((row) => {
      if (typeof occurrence === "string")
        return [
          row.occurrenceKey,
          row.occurrenceLocator,
          row.line,
          row.occurrencePosition,
        ].some((value) => String(value ?? "") === occurrence);
      return [
        "occurrenceKey",
        "occurrenceLocator",
        "occurrencePosition",
        "line",
        "sourcePath",
        "sourceChecksum",
      ]
        .filter((field) => Object.hasOwn(occurrence, field))
        .every(
          (field) => String(row[field] ?? "") === String(occurrence[field]),
        );
    });
    if (candidates.length !== 1)
      throw new Error(
        candidates.length
          ? "An occurrence selector matches more than one source row."
          : "The selected occurrence is missing from the preview.",
      );
    return candidates[0];
  };
  function include(selector) {
    const row = resolveRow(selector);
    if (selected.has(row)) return;
    if (!row)
      throw new Error(
        "A selected source or its dependency is missing from the preview.",
      );
    selected.add(row);
    for (const [field, value] of Object.entries(row)) {
      if (field.endsWith("SourceKey") && typeof value === "string")
        include(value);
    }
    for (const member of row.memberTaskKeys ?? []) include(member);
    if (row.contextPath) {
      const note = preview.notes?.find(
        (candidate) => candidate.path === row.contextPath,
      );
      if (note) include(note.key);
    }
  }
  for (const selector of keys) include(selector);
  return {
    ...preview,
    ...Object.fromEntries(
      families.map((f) => [
        f,
        (preview[f] ?? []).filter((row) => selected.has(row)),
      ]),
    ),
  };
}

async function run(args) {
  const [action, ...flags] = args;
  const { values } = parseArgs({
    args: flags,
    options: {
      preview: { type: "string" },
      keys: { type: "string" },
      all: { type: "boolean" },
      output: { type: "string" },
      plan: { type: "string" },
      snapshot: { type: "string" },
      confirm: { type: "string" },
      decisions: { type: "string" },
      assets: { type: "string" },
    },
  });
  if (action === "plan" || action === "graph-plan") {
    if (action === "graph-plan" && values.keys)
      throw new Error(
        "graph-plan does not accept --keys; its canonical --plan defines the migration scope.",
      );
    if (
      !values.preview ||
      !values.output ||
      (action === "plan" && Boolean(values.keys) === Boolean(values.all)) ||
      (action === "graph-plan" && !values.plan)
    )
      throw new Error(
        "Provide --preview and --output. Choose --keys or --all for plan, or the selected canonical --plan for graph-plan.",
      );
    const preview = JSON.parse(await readFile(values.preview, "utf8"));
    const chosen = values.keys
      ? scopePreview(preview, JSON.parse(await readFile(values.keys, "utf8")))
      : preview;
    let plan =
      action === "graph-plan"
        ? buildHqGraphMigrationPlan(preview, {
            batchId: randomUUID(),
            canonicalPlan: approveHqMigrationPlan(
              JSON.parse(await readFile(values.plan, "utf8")),
            ),
          })
        : buildHqMigrationPlan(chosen, {
            batchId: randomUUID(),
            includeArchived: true,
          });
    if (values.decisions) {
      if (action !== "plan")
        throw new Error("Decisions apply to canonical plans.");
      plan = applyHqMigrationDecisions(
        plan,
        JSON.parse(await readFile(values.decisions, "utf8")),
      );
    }
    const bytes = JSON.stringify(plan, null, 2) + "\n";
    await writeFile(values.output, bytes, { flag: "wx", mode: 0o600 });
    return {
      batchId: plan.batchId,
      entries: plan.entries.length,
      sha256: sha(bytes),
    };
  }
  if (
    !["apply", "rollback", "status", "rehearse"].includes(action) ||
    !values.plan ||
    !process.env.DATABASE_URL
  )
    throw new Error(
      "Set DATABASE_URL and provide apply, status or rollback with --plan FILE.",
    );
  const bytes = await readFile(values.plan);
  const plan = JSON.parse(bytes.toString("utf8"));
  if (["apply", "rollback"].includes(action) && sha(bytes) !== values.confirm)
    throw new Error(
      "Provide --confirm with the SHA-256 of the exact reviewed plan file.",
    );
  if (["apply", "rehearse"].includes(action) && !values.snapshot)
    throw new Error("Provide the verified source directory with --snapshot.");
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
  try {
    const graph = plan.format === HQ_GRAPH_MIGRATION_FORMAT;
    if (action === "status") {
      return await sql.begin("read only", async (tx) => {
        const [batch] =
          await tx`SELECT id,state,expected_counts,actual_counts FROM ${tx(graph ? "hq_graph_migration_batches" : "hq_migration_batches")} WHERE owner_key='local' AND id=${plan.batchId}`;
        const outcomes =
          await tx`SELECT entry_kind,status,count(*)::int AS count FROM ${tx(graph ? "hq_graph_migration_entries" : "hq_migration_entries")} WHERE batch_id=${plan.batchId} GROUP BY entry_kind,status ORDER BY entry_kind,status`;
        return { batch: batch ?? null, outcomes };
      });
    }
    if (action === "rollback")
      return graph
        ? await rollbackHqGraphMigration(sql, plan.batchId)
        : await rollbackHqMigration(sql, plan.batchId);
    if (graph) {
      const approved = approveHqGraphMigrationPlan(plan),
        options = {
          snapshot: resolve(values.snapshot),
          assetRoot: values.assets ?? process.env.MOMENTUM_ASSET_ROOT,
        };
      return action === "rehearse"
        ? await rehearseHqGraphMigration(sql, approved, options)
        : await applyHqGraphMigration(sql, approved, options);
    }
    if (action === "rehearse")
      throw new Error(
        "For a canonical rehearsal, apply the plan to a disposable workspace.",
      );
    return await applyHqMigration(sql, approveHqMigrationPlan(plan), {
      snapshot: resolve(values.snapshot),
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  run(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.code ?? error.message);
      process.exitCode = 1;
    });
