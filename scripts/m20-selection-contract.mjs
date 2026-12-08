import { canonicalJson } from "./m20-canonical-json.mjs";
import { createHash } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NAME = /^[a-z][a-z0-9_]*$/;
const HASH = /^[a-f0-9]{64}$/;
const secretKeys = new Set([
  "authorization",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "leasetoken",
  "executionkey",
  "nativesessionid",
  "nativeexecutionid",
  "password",
  "credentials",
  "credential",
  "bearer",
  "secret",
  "clientsecret",
  "providersecret",
  "runnersecret",
  "headers",
  "cookies",
  "cookie",
  "environment",
  "env",
  "cwd",
  "homedir",
  "machinepath",
  "absolutepath",
  "mounts",
  "socketpath",
  "providerruntime",
  "providerprompt",
  "rawproviderresponse",
  "stdout",
  "stderr",
]);
const emptyFacilityKeys = new Set(["mounts", "sockets", "secrets"]);
const runScopeFields = new Set(
  "kind contentItemId projectCandidates sourcePreviewIds sourcePreviewChecksums sourcePreview goal questTitle questNotes items capabilityIds revisionNote priorArtifact companion guideSources movement sourceRefs proposalVersion immutableArtifactChecksum selectionFingerprint fixtureRevision destination unresolvedSources".split(
    " ",
  ),
);
const runEventFields = new Set(
  "action acceptedRunVersion approvalFingerprint approvalId approvalRequestId assistantRequestId baseArtifactChecksum baseProposalVersion command destination expectedRunVersion finish firstEventMs harness harnessId immutableArtifactChecksum inputTokens kind nextRunId nextStep note outputTokens phase previousRunId proposalVersion queueWaitMs questId reason replace requestFingerprint requestId resultRunId runId scenario selectedItemIds selectionFingerprint simulated target title version".split(
    " ",
  ),
);
const selections = Object.freeze({
  projectIds: ["projects", ["id"], "uuid"],
  questIds: ["quests", ["id"], "uuid"],
  habitIds: ["habits", ["id"], "uuid"],
  recurringTaskIds: ["recurring_tasks", ["id"], "uuid"],
  runIds: ["agent_runs", ["id"], "uuid"],
  itemIds: ["content_items", ["id"], "uuid"],
  personIds: ["people", ["id"], "uuid"],
  collectionIds: ["review_collections", ["id"], "uuid"],
  recurrenceIds: ["recurrences", ["id"], "uuid"],
  weekStarts: ["weekly_weeks", ["week_start"], "date"],
  acceptedBatchIds: ["import_batches", ["id"], "uuid"],
  movementRequestIds: ["assistant_requests", ["id"], "uuid"],
  templateReceiptIds: ["template_apply_receipts", ["request_id"], "uuid"],
  portfolioReceiptIds: ["portfolio_batch_receipts", ["request_id"], "uuid"],
  reviewItemIds: ["movement_review_items", ["id"], "uuid"],
  reviewSourceIds: ["movement_review_sources", ["id"], "uuid"],
});
const MAX_RECORDS = 20_000;

export function digestRecovery(value) {
  return createHash("sha256").update(value).digest("hex");
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

export function exactRecoveryKeys(value, allowed, label) {
  if (
    !object(value) ||
    Object.keys(value).length !== allowed.length ||
    allowed.some((key) => !Object.hasOwn(value, key))
  )
    throw new Error(label + " has missing or unsupported fields");
}

function portableJson(value, depth = 0) {
  if (depth > 32) return false;
  if (Array.isArray(value))
    return value.every((child) => portableJson(child, depth + 1));
  if (object(value))
    return Object.entries(value).every(([key, child]) => {
      const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (emptyFacilityKeys.has(normalized))
        return Array.isArray(child) && child.length === 0;
      return !secretKeys.has(normalized) && portableJson(child, depth + 1);
    });
  return (
    value === null ||
    typeof value === "boolean" ||
    (typeof value === "string" &&
      !/\b(?:Authorization\s*:\s*Bearer\s+\S+|postgres(?:ql)?:\/\/[^\s/@]+:[^\s/@]+@|oc_sk_[\w-]{12,})/i.test(
        value,
      )) ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function typeMatches(value, type) {
  if (type?.endsWith("?"))
    return value === null || typeMatches(value, type.slice(0, -1));
  switch (type) {
    case "uuid":
      return typeof value === "string" && UUID.test(value);
    case "owner":
      return value === "local";
    case "text":
      return typeof value === "string" && !value.includes("\u0000");
    case "date":
      return (
        typeof value === "string" &&
        DATE.test(value) &&
        !Number.isNaN(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value
      );
    case "timestamp":
      return (
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}T/.test(value) &&
        !Number.isNaN(Date.parse(value))
      );
    case "int":
      return (
        Number.isSafeInteger(value) &&
        value >= -2_147_483_648 &&
        value <= 2_147_483_647
      );
    case "bigint":
      return Number.isSafeInteger(value);
    case "bool":
      return typeof value === "boolean";
    case "json":
      return portableJson(value);
    case "uuidArray":
    case "textArray":
      return (
        Array.isArray(value) &&
        value.every((entry) => typeMatches(entry, type.slice(0, -5)))
      );
    default:
      throw new Error("unknown recovery contract field type");
  }
}

export function normalizeRecoverySelection(selection) {
  if (
    !object(selection) ||
    selection.version !== 1 ||
    Object.keys(selection).some(
      (name) => name !== "version" && !Object.hasOwn(selections, name),
    )
  )
    throw new Error("unsupported recovery selection");
  const selected = { version: 1 };
  let count = 0;
  for (const [name, [, , type]] of Object.entries(selections)) {
    if (!Object.hasOwn(selection, name)) continue;
    const values = selection[name];
    if (
      !Array.isArray(values) ||
      !values.length ||
      values.some((value) => !typeMatches(value, type)) ||
      new Set(values).size !== values.length
    )
      throw new Error("invalid recovery selection for " + name);
    count += values.length;
    selected[name] = [...values].sort();
  }
  if (!count || count > 100) throw new Error("select between 1 and 100 roots");
  return selected;
}

function targets(selection) {
  return Object.entries(selections).flatMap(([name, [table, columns]]) =>
    (selection[name] ?? []).map((value) => ({
      table,
      columns,
      values: [value],
    })),
  );
}

function identity(profile, data) {
  return canonicalJson(profile.key.map((name) => data[name]));
}

export function makeRecoveryRegistry(profiles) {
  const registry = new Map();
  for (const profile of profiles) {
    const { table, fields, key } = profile;
    if (
      !NAME.test(table) ||
      registry.has(table) ||
      !Array.isArray(key) ||
      !key.length ||
      key.some((name) => !Object.hasOwn(fields, name)) ||
      Object.keys(fields).some((name) => !NAME.test(name))
    )
      throw new Error("invalid checked-in recovery profile");
    registry.set(table, profile);
  }
  return registry;
}

function validateRow(profile, data) {
  exactRecoveryKeys(data, Object.keys(profile.fields), profile.table);
  for (const [name, type] of Object.entries(profile.fields)) {
    if (!typeMatches(data[name], type))
      throw new Error("invalid recovery field: " + profile.table + "." + name);
  }
  const runShape =
    profile.table === "agent_runs"
      ? [data.scope, runScopeFields]
      : profile.table === "run_events"
        ? [data.payload, runEventFields]
        : null;
  if (
    runShape &&
    (!object(runShape[0]) ||
      Object.keys(runShape[0]).some((key) => !runShape[1].has(key)))
  )
    throw new Error("unsupported portable run metadata");
  if (
    profile.table === "run_events" &&
    Object.hasOwn(data.payload, "requestFingerprint") &&
    (typeof data.payload.requestFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(data.payload.requestFingerprint))
  )
    throw new Error("invalid portable run request fingerprint");
  if (profile.validate?.(data) === false)
    throw new Error("unsupported recovery record state: " + profile.table);
}

function relationships(profile, data) {
  const refs = (profile.refs ?? []).flatMap(({ table, target, columns }) => {
    const values = columns.map((name) => data[name]);
    if (values.some((value) => value === null)) return [];
    return [{ table, columns: target, values }];
  });
  return {
    refs: [...refs, ...(profile.references?.(data) ?? [])],
    children: (profile.children ?? []).map(({ table, columns, source }) => ({
      table,
      columns,
      values: source.map((name) => data[name]),
    })),
  };
}

function quote(name) {
  if (!NAME.test(name)) throw new Error("invalid recovery schema identifier");
  return '"' + name + '"';
}

function profileFor(registry, table) {
  const profile = registry.get(table);
  if (!profile)
    throw new Error("unsupported reachable recovery family: " + table);
  return profile;
}

export async function selectRecoveryRows(tx, profile, filter) {
  const fields = Object.keys(profile.fields);
  const clauses = [];
  const args = [];
  if (filter) {
    if (
      filter.columns.length !== filter.values.length ||
      filter.columns.some((name) => !Object.hasOwn(profile.fields, name))
    )
      throw new Error("invalid recovery reference contract");
    for (const [index, name] of filter.columns.entries()) {
      args.push(filter.values[index]);
      clauses.push(quote(name) + " = $" + args.length);
    }
  }
  if (profile.fields.owner_key && !filter?.columns.includes("owner_key"))
    clauses.push("owner_key = 'local'");
  const where = clauses.length ? " WHERE " + clauses.join(" AND ") : "";
  const order = profile.key.map(quote).join(", ");
  const rows = await tx.unsafe(
    "SELECT to_jsonb(projected) AS data FROM (SELECT " +
      fields.map(quote).join(", ") +
      " FROM public." +
      quote(profile.table) +
      where +
      " ORDER BY " +
      order +
      " LIMIT " +
      (MAX_RECORDS + 1) +
      ") projected",
    args,
  );
  if (rows.length > MAX_RECORDS)
    throw new Error("recovery family exceeds the record limit");
  return rows.map(({ data }) => data);
}

function makeRecord(profile, data) {
  validateRow(profile, data);
  const body = { type: profile.table, id: identity(profile, data), data };
  return { ...body, sha256: digestRecovery(canonicalJson(body)) };
}

function compareRecords(a, b) {
  return a.type < b.type
    ? -1
    : a.type > b.type
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;
}

export async function readRecoveryGraph(tx, registry, input) {
  const selection = normalizeRecoverySelection(input);
  const records = new Map();
  const expanded = new Set();
  const queue = targets(selection).map((filter) => ({
    filter,
    required: true,
  }));
  for (let index = 0; index < queue.length; index++) {
    const { filter, required } = queue[index];
    const queryKey = canonicalJson([filter, required]);
    if (expanded.has(queryKey)) continue;
    expanded.add(queryKey);
    const profile = profileFor(registry, filter.table);
    const rows = await selectRecoveryRows(tx, profile, filter);
    if (required && rows.length !== 1)
      throw new Error(
        "missing or ambiguous recovery reference: " + filter.table,
      );
    for (const data of rows) {
      const row = makeRecord(profile, data);
      const key = row.type + ":" + row.id;
      if (records.has(key)) continue;
      if (records.size >= MAX_RECORDS)
        throw new Error("recovery graph exceeds the record limit");
      records.set(key, row);
      const { refs, children } = relationships(profile, data);
      queue.push(
        ...refs.map((reference) => ({ filter: reference, required: true })),
        ...children.map((reference) => ({
          filter: reference,
          required: false,
        })),
      );
    }
  }
  const result = [...records.values()].sort(compareRecords);
  validateRecoveryRecords(result, registry, selection);
  return result;
}

function referenceIndex(records) {
  const groups = Map.groupBy(records, (row) => row.type);
  const indexes = new Map();
  return ({ table, columns, values }) => {
    const key = canonicalJson([table, columns]);
    if (!indexes.has(key)) {
      const rows = groups.get(table) ?? [];
      const valuesByKey = Map.groupBy(rows, ({ data }) =>
        canonicalJson(
          columns.map((column) => {
            if (!Object.hasOwn(data, column))
              throw new Error("invalid checked-in recovery reference");
            return data[column];
          }),
        ),
      );
      indexes.set(key, valuesByKey);
    }
    return indexes.get(key).get(canonicalJson(values)) ?? [];
  };
}

function validateImportProofs(records) {
  const groups = Map.groupBy(records, ({ type }) => type);
  const entries = Map.groupBy(
    groups.get("import_ledger_entries") ?? [],
    ({ data }) => data.batch_id,
  );
  const proofs = new Map(
    (groups.get("import_apply_receipt_proofs") ?? []).map(({ data }) => [
      data.entry_id,
      data,
    ]),
  );
  const receipts = new Map(
    (groups.get("import_operation_receipts") ?? []).map(({ data }) => [
      data.request_id,
      data,
    ]),
  );
  for (const { data: batch } of groups.get("import_batches") ?? []) {
    const selected = entries.get(batch.id) ?? [];
    if (!selected.length) throw new Error("import batch has no recovery proof");
    for (const { data: entry } of selected) {
      const proof = proofs.get(entry.id);
      const receipt = proof && receipts.get(proof.request_id);
      if (
        !receipt ||
        receipt.operation !== "apply" ||
        proof.batch_id !== batch.id ||
        proof.sequence !== entry.sequence ||
        proof.lease_fence < 1 ||
        proof.lease_fence > batch.lease_fence ||
        receipt.entry_id !== entry.id ||
        receipt.batch_id !== batch.id ||
        receipt.sequence !== entry.sequence ||
        proof.canonical_apply_hash !== receipt.receipt_checksum ||
        proof.canonical_apply_hash !== entry.operation_receipt_checksum
      )
        throw new Error("import entry is missing its matching apply proof");
    }
  }
}

export function validateRecoveryRecords(records, registry, input) {
  const selection = normalizeRecoverySelection(input);
  if (
    !Array.isArray(records) ||
    !records.length ||
    records.length > MAX_RECORDS
  )
    throw new Error("invalid recovery record count");
  let earlier;
  for (const row of records) {
    exactRecoveryKeys(row, ["type", "id", "data", "sha256"], "recovery record");
    const profile = profileFor(registry, row.type);
    const expected = makeRecord(profile, row.data);
    if (expected.id !== row.id || expected.sha256 !== row.sha256)
      throw new Error("recovery record identity or checksum mismatch");
    if (earlier && compareRecords(earlier, row) >= 0)
      throw new Error("duplicate or unordered recovery records");
    earlier = row;
  }
  const find = referenceIndex(records);
  const queue = targets(selection).map((ref) => ({ ref, required: true }));
  const seen = new Set();
  const seenFilters = new Set();
  for (let index = 0; index < queue.length; index++) {
    const { ref, required } = queue[index];
    const filterKey = canonicalJson([ref, required]);
    if (seenFilters.has(filterKey)) continue;
    seenFilters.add(filterKey);
    profileFor(registry, ref.table);
    const hits = find(ref);
    if (required && hits.length !== 1)
      throw new Error("incomplete recovery reference: " + ref.table);
    for (const row of hits) {
      if (seen.has(row)) continue;
      seen.add(row);
      const { refs, children } = relationships(
        registry.get(row.type),
        row.data,
      );
      queue.push(
        ...refs.map((item) => ({ ref: item, required: true })),
        ...children.map((item) => ({ ref: item, required: false })),
      );
    }
  }
  if (seen.size !== records.length)
    throw new Error(
      "bundle contains records outside the selected recovery graph",
    );
  validateImportProofs(records);
  return records;
}

export function orderRecoveryRecords(records, registry) {
  const find = referenceIndex(records);
  const visited = new Set();
  const active = new Set();
  const ordered = [];
  for (const row of records) visit(row);
  return ordered;

  function visit(row) {
    if (visited.has(row)) return;
    if (active.has(row))
      throw new Error("cyclic recovery insertion dependency");
    active.add(row);
    const profile = registry.get(row.type);
    // Semantic references define closure. Only actual foreign keys order inserts.
    for (const { table, columns, target, deferInsert } of profile.refs ?? []) {
      const values = columns.map((name) => row.data[name]);
      if (deferInsert || values.includes(null)) continue;
      for (const dependency of find({ table, columns: target, values })) {
        if (dependency !== row) visit(dependency);
      }
    }
    active.delete(row);
    visited.add(row);
    ordered.push(row);
  }
}

export async function insertRecoveryRow(tx, profile, data, replace = false) {
  const fields = Object.keys(profile.fields).map(quote);
  const list = fields.join(", ");
  const table = "public." + quote(profile.table);
  const conflict = replace
    ? " ON CONFLICT (" +
      profile.key.map(quote).join(", ") +
      ") DO UPDATE SET " +
      Object.keys(profile.fields)
        .filter((name) => !profile.key.includes(name))
        .map((name) => quote(name) + " = EXCLUDED." + quote(name))
        .join(", ")
    : "";
  try {
    await tx.unsafe(
      "INSERT INTO " +
        table +
        " (" +
        list +
        ") SELECT " +
        list +
        " FROM jsonb_populate_record(NULL::" +
        table +
        ", $1::jsonb)" +
        conflict,
      [tx.json(data)],
    );
  } catch (error) {
    throw new Error("destination rejected recovery record: " + profile.table, {
      cause: error,
    });
  }
}

export function recoveryCounts(records) {
  const counts = {};
  for (const { type } of records) counts[type] = (counts[type] ?? 0) + 1;
  return counts;
}

export function isRecoveryHash(value) {
  return typeof value === "string" && HASH.test(value);
}
