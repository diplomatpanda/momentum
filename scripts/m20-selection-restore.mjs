import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { assertSafeAncestors, assertSafeEntry } from "./m20-export.mjs";
import {
  publishNoReplace,
  readPublishedAsset,
} from "./m20-project-export-publish.mjs";
import { canonicalJson } from "./m20-canonical-json.mjs";
import {
  assertRecoveryMigrations,
  readBundledAsset,
  recoveryRegistry,
  validateSelectedBundle,
} from "./m20-selection.mjs";
import {
  insertRecoveryRow,
  orderRecoveryRecords,
} from "./m20-selection-contract.mjs";

const identity = (profile, value) =>
  canonicalJson(profile.key.map((key) => value[key]));
const sortRows = (rows) => rows.map(canonicalJson).sort();
const same = (left, right) => canonicalJson(left) === canonicalJson(right);
const protectedBaselines = new Set([
  "schema_migrations",
  "agents",
  "agent_grants",
]);

async function tableNames(tx) {
  const rows =
    await tx`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`;
  return rows.map(({ tablename }) => {
    if (!/^[a-z][a-z0-9_]*$/.test(tablename))
      throw new Error("unsupported disposable table name");
    return tablename;
  });
}

async function tableValues(tx, name) {
  if (!/^[a-z][a-z0-9_]*$/.test(name))
    throw new Error("invalid disposable table name");
  const rows = await tx.unsafe(
    'SELECT to_jsonb(t) AS data FROM public."' + name + '" t LIMIT 20001',
  );
  if (rows.length > 20_000)
    throw new Error("disposable table exceeds the recovery bound");
  return rows.map(({ data }) => data);
}

/** Capture trusted baseline rows immediately after the factory completes migrations. */
export async function captureRecoveryBaseline(tx) {
  await tx`SET LOCAL TIME ZONE 'UTC'`;
  const inventory = await tableNames(tx);
  const seeded = new Map();
  for (const name of inventory) {
    const data = await tableValues(tx, name);
    if (!data.length) continue;
    if (!protectedBaselines.has(name))
      throw new Error("disposable recovery baseline contains workspace state");
    seeded.set(name, data);
  }
  return { inventory, seeded };
}

async function assertSandbox(tx, state) {
  if (!/^momentum_m20_[a-z0-9_]+$/.test(state.name) || !state.baseline)
    throw new Error(
      "selected recovery requires an attested fresh disposable sandbox",
    );
  const [database] = await tx`SELECT current_database() AS name`;
  if (database?.name !== state.name)
    throw new Error("disposable recovery database identity changed");
  const [attested] =
    await tx`SELECT nonce FROM pg_temp.momentum_restore_attestation WHERE nonce=${state.nonce}`;
  if (!attested) throw new Error("disposable recovery attestation expired");
  await assertRecoveryMigrations(tx);
  if (!same(await tableNames(tx), state.baseline.inventory))
    throw new Error("disposable recovery table inventory changed");
}

function projected(profile, value) {
  return Object.fromEntries(
    Object.keys(profile.fields).map((key) => [key, value[key]]),
  );
}

async function inspectDestination(tx, registry, state, records) {
  const groups = Map.groupBy(records, ({ type }) => type);
  let exactBaseline = true;
  let exactReplay = true;
  const replacements = new Set();
  for (const table of state.baseline.inventory) {
    const profile = registry.get(table);
    const seeded = state.baseline.seeded.get(table) ?? [];
    if (!profile) {
      if (!same(sortRows(await tableValues(tx, table)), sortRows(seeded)))
        throw new Error("unexpected state in disposable table: " + table);
      continue;
    }
    const current = sortRows(
      (await tableValues(tx, table)).map((row) => projected(profile, row)),
    );
    const initial = seeded.map((row) => projected(profile, row));
    const overlay = new Map(
      initial.map((row) => [identity(profile, row), row]),
    );
    for (const { data } of groups.get(table) ?? []) {
      const key = identity(profile, data);
      if (overlay.has(key)) replacements.add(table + ":" + key);
      overlay.set(key, data);
    }
    exactBaseline &&= same(current, sortRows(initial));
    exactReplay &&= same(current, sortRows([...overlay.values()]));
  }
  if (!exactBaseline && !exactReplay)
    throw new Error(
      "disposable recovery destination differs from the selected bundle",
    );
  if (records.some(({ type }) => !state.baseline.inventory.includes(type)))
    throw new Error("recovery bundle requires a missing destination table");
  if (
    (
      await tx`SELECT 1 FROM agent_runs WHERE cleanup_pending OR native_session_id IS NOT NULL OR execution_key IS NOT NULL LIMIT 1`
    ).length
  )
    throw new Error(
      "disposable recovery destination contains active runner state",
    );
  return { replay: !exactBaseline && exactReplay, replacements };
}

async function inspectAssets(root, manifest) {
  if (!isAbsolute(root)) throw new Error("restore asset root must be absolute");
  await assertSafeAncestors(root);
  const info = await assertSafeEntry(root, { directory: true });
  if (
    process.platform !== "linux" ||
    (info.mode & 0o077) !== 0 ||
    info.uid !== process.getuid()
  )
    throw new Error("restore asset root must be privately owned");
  const expected = Map.groupBy(manifest.attachments, ({ sha256 }) =>
    sha256.slice(0, 2),
  );
  const existing = new Set();
  for (const shard of await readdir(root)) {
    if (!expected.has(shard))
      throw new Error("restore asset root contains unrelated bytes");
    await assertSafeEntry(join(root, shard), { directory: true });
    const byHash = new Map(
      expected.get(shard).map((asset) => [asset.sha256, asset]),
    );
    for (const name of await readdir(join(root, shard))) {
      const asset = byHash.get(name);
      if (!asset)
        throw new Error("restore asset root contains unrelated bytes");
      await readPublishedAsset(root, asset);
      existing.add(name);
    }
  }
  return manifest.attachments.filter(({ sha256 }) => !existing.has(sha256));
}

async function publishAssets(root, validated, missing) {
  if (!missing.length) return;
  const stage = join(root, ".m20-restore-" + randomUUID());
  await mkdir(stage, { mode: 0o700 });
  try {
    for (const attachment of missing)
      await writeFile(
        join(stage, attachment.sha256),
        await readBundledAsset(validated.root, attachment),
        { mode: 0o600, flag: "wx" },
      );
    for (const attachment of missing) {
      const checksum = attachment.sha256;
      const shard = join(root, checksum.slice(0, 2));
      try {
        await mkdir(shard, { mode: 0o700 });
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      await assertSafeEntry(shard, { directory: true });
      const target = join(shard, checksum);
      try {
        await lstat(target);
        throw new Error("restore asset appeared after the destination check");
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      await publishNoReplace(join(stage, checksum), target);
    }
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
}

async function insertRecords(tx, registry, records, replacements) {
  const accepted = Map.groupBy(
    records.filter(
      ({ type, data }) => type === "run_events" && data.type === "accepted",
    ),
    ({ data }) => data.run_id,
  );
  const pending = [];
  for (const row of records) {
    const profile = registry.get(row.type);
    let data = row.data;
    if (
      row.type === "agent_runs" &&
      data.run_kind === "assistant_coordinator" &&
      data.review_state === "accepted"
    ) {
      const events = accepted.get(data.id);
      const event = events?.[0]?.data;
      if (
        events?.length !== 1 ||
        data.version < 2 ||
        event.payload?.expectedRunVersion !== data.version - 1 ||
        event.payload?.acceptedRunVersion !== data.version ||
        event.payload?.approvalRequestId !== event.request_id
      )
        throw new Error(
          "accepted Coordinator run lacks its exact approval event",
        );
      pending.push(data);
      data = { ...data, review_state: "pending", version: data.version - 1 };
    }
    await insertRecoveryRow(
      tx,
      profile,
      data,
      replacements.has(row.type + ":" + row.id),
    );
  }
  for (const { id, version } of pending)
    await tx`UPDATE public.agent_runs SET review_state='accepted',version=${version} WHERE id=${id}`;
}

export async function restoreRecoveryBundle({
  sandbox,
  bundleDirectory,
  assetRoot,
}) {
  const { requireRestoreSandboxCapability } =
    await import("./m20-disposable-destination.mjs");
  const state = requireRestoreSandboxCapability(sandbox);
  const validated = await validateSelectedBundle(bundleDirectory);
  const registry = await recoveryRegistry();
  const ordered = orderRecoveryRecords(validated.records, registry);
  return state.begin(async (tx) => {
    await tx`SET LOCAL TIME ZONE 'UTC'`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"momentum:m20:restore:" + state.name}, 0))`;
    await assertSandbox(tx, state);
    const destination = await inspectDestination(tx, registry, state, ordered);
    const missing = await inspectAssets(
      assetRoot,
      validated.manifest,
      destination.replay,
    );
    if (!destination.replay)
      await insertRecords(tx, registry, ordered, destination.replacements);
    await tx`SET CONSTRAINTS ALL IMMEDIATE`;
    await publishAssets(assetRoot, validated, missing);
    return {
      mode: destination.replay ? "replay" : "restored",
      recordCounts: validated.recordCounts,
      recordsSha256: validated.recordsSha256,
    };
  });
}
