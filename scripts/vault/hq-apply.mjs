import { createHash } from "node:crypto";
import path from "node:path";
import { canonicalJson } from "../m20-canonical-json.mjs";
import { noteSubtypeTags } from "./hq-note-classification.mjs";
import { destinationId } from "./pilot-destinations.mjs";
import { readVerifiedSource, VerifiedSourceError } from "./verified-source.mjs";

export const HQ_MIGRATION_FORMAT = "momentum-hq-migration-v1";
const HASH = /^[0-9a-f]{64}$/iu;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const KINDS = new Set([
  "project-area",
  "project",
  "quest-group",
  "quest",
  "note",
  "link",
  "review",
  "weekly",
]);

export class HqMigrationError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "HqMigrationError";
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new HqMigrationError(code, message);
};

function sanitizeRetiredLibraryMetadata(value) {
  if (Array.isArray(value)) return value.map(sanitizeRetiredLibraryMetadata);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          ![
            "context",
            "userComment",
            "originalUserComment",
            "reviewStage",
            "reviewPriority",
            "user_comment",
            "original_user_comment",
            "review_stage",
            "review_priority",
          ].includes(key),
      )
      .map(([key, child]) => [key, sanitizeRetiredLibraryMetadata(child)]),
  );
}

function sanitizedEntryMapping(entry) {
  return ["note", "link", "review"].includes(entry.entryKind)
    ? sanitizeRetiredLibraryMetadata(entry.mapping)
    : entry.mapping;
}
function stripUndefined(value) {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, stripUndefined(item)]),
    );
  return value;
}
const checksum = (value) =>
  createHash("sha256")
    .update(canonicalJson(stripUndefined(value)), "utf8")
    .digest("hex");
function planChecksum(plan) {
  return checksum({
    ...plan,
    contract: { ...plan.contract, planChecksum: "0".repeat(64) },
  });
}

function checkedPath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\\") ||
    path.posix.isAbsolute(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    fail("invalid-source-path");
  return value;
}

function normalizedTags(values) {
  const seen = new Set();
  for (const value of values.flatMap((item) =>
    Array.isArray(item) ? item : [item],
  )) {
    const tag = String(value ?? "")
      .replace(/^#+/u, "")
      .trim()
      .replace(/\s+/gu, " ");
    if (tag && tag.length <= 40) seen.add(tag.toLowerCase());
  }
  return [...seen].slice(0, 12);
}

function noteMetadata(note) {
  const fields =
    note.fields && typeof note.fields === "object" ? note.fields : {};
  const explicit = [
    ...(Array.isArray(fields.tags) ? fields.tags : []),
    ...(Array.isArray(fields.topics) ? fields.topics : []),
    ...(Array.isArray(fields.keywords) ? fields.keywords : []),
  ];
  // Preserve subtype tags before the owner's broad topic list so the bounded
  // UI tag set never silently drops classification metadata.
  const tags = [...noteSubtypeTags(note.subtypes, fields), ...explicit];
  const parts = String(note.path ?? "")
    .replaceAll("\\", "/")
    .split("/");
  if (parts[0]?.toLowerCase() === "16 - zettelkasten" && parts[1])
    tags.push(`topic:${parts[1]}`);
  return {
    tags: normalizedTags(tags),
    aliases: Array.isArray(fields.aliases) ? fields.aliases : [],
    properties: fields,
    originalUrl: fields.url ?? fields.original_url ?? null,
    createdAt: fields.created ?? fields.created_at ?? null,
  };
}

async function readVerified(snapshot, entry) {
  try {
    return await readVerifiedSource(snapshot, entry);
  } catch (error) {
    if (error instanceof VerifiedSourceError) fail(error.code, error.message);
    throw error;
  }
}

function stableDestination(kind, entry) {
  const id = entry.destinationId ?? destinationId(kind, entry.sourceKey);
  if (!UUID.test(id)) fail("invalid-destination-id");
  return id;
}

function normalizeEntry(entry, sequence) {
  if (!entry || !KINDS.has(entry.entryKind)) fail("invalid-entry-kind");
  if (typeof entry.sourceKey !== "string" || !entry.sourceKey.trim())
    fail("invalid-source-key");
  if (typeof entry.sourcePath !== "string") fail("invalid-source-path");
  checkedPath(entry.sourcePath);
  if (!HASH.test(entry.sourceChecksum ?? "")) fail("invalid-source-checksum");
  const decision = entry.decision ?? "create";
  if (!["create", "reuse", "link", "unresolved", "skip"].includes(decision))
    fail("invalid-entry-decision");
  return {
    ...entry,
    sequence,
    decision,
    destinationId:
      entry.destinationId ??
      (decision === "unresolved" || decision === "skip"
        ? null
        : stableDestination(entry.entryKind, entry)),
    mapping:
      entry.mapping && typeof entry.mapping === "object" ? entry.mapping : {},
  };
}

/** Validate the owner-reviewed writer-ready HQ plan before opening a DB. */
export function validateHqPlan(plan) {
  if (!plan || plan.format !== HQ_MIGRATION_FORMAT) fail("invalid-plan-format");
  const contract = plan.contract ?? plan;
  for (const key of ["sourceFingerprint", "manifestChecksum", "planChecksum"])
    if (!HASH.test(contract[key] ?? "")) fail(`invalid-plan-${key}`);
  if (plan.writerAuthorized !== true && plan.status !== "approved")
    fail("plan-not-approved");
  if (!Array.isArray(plan.entries) || plan.entries.length === 0)
    fail("invalid-plan-entries");
  if (plan.entries.length > 5000) fail("plan-entry-limit");
  const seen = new Set();
  const entries = plan.entries.map((entry, index) => {
    const normalized = normalizeEntry(entry, index + 1);
    if (seen.has(normalized.sourceKey)) fail("duplicate-source-key");
    seen.add(normalized.sourceKey);
    return normalized;
  });
  if (contract.planChecksum !== planChecksum({ ...plan, contract }))
    fail("plan-checksum-mismatch");
  return { ...plan, contract, entries };
}

/** Convert the source-only HQ preview into a deterministic migration plan. */
export function buildHqMigrationPlan(
  preview,
  { batchId, includeArchived = false } = {},
) {
  if (!preview || preview.format !== "momentum-hq-migration-preview-v1")
    fail("invalid-preview-format");
  if (!UUID.test(batchId ?? "")) fail("invalid-batch-id");
  const sourceByPath = new Map(
    (preview.sourceFiles ?? []).map((file) => [file.path, file.path && file]),
  );
  const noteKeyByPath = new Map(
    (preview.notes ?? []).map((note) => [note.path, note.key]),
  );
  const entries = [];
  const usedSourceKeys = new Set();
  const add = (item, entryKind, mapping = {}, decision = "create") => {
    const sourcePath = item.path ?? item.sourcePath;
    const source = sourceByPath.get(sourcePath);
    if (!source || !HASH.test(source.sha256 ?? ""))
      fail("preview-source-missing");
    const reconciliation = item.reconciliation?.status;
    const reused =
      reconciliation === "reuse" && item.reconciliation.destinationId;
    const preserved =
      reconciliation === "preserved-deleted" ||
      reconciliation === "source-only";
    const needsReview = ["review", "conflict", "missing", "ambiguous"].includes(
      reconciliation,
    );
    const sensitiveHold = item.sensitiveReview === true;
    const duplicateHold = item.duplicateIdentity === true;
    const effectiveDecision =
      sensitiveHold || duplicateHold
        ? "unresolved"
        : reused
          ? "reuse"
          : preserved
            ? "skip"
            : needsReview
              ? "unresolved"
              : decision;
    const identityKey = item.key;
    const occurrenceLocator =
      item.occurrenceLocator ??
      (item.line !== undefined
        ? `line:${item.line}`
        : item.occurrencePosition !== undefined
          ? `position:${item.occurrencePosition}`
          : `sequence:${entries.length + 1}`);
    let manifestKey = duplicateHold
      ? `${identityKey}:occurrence:${source.sha256}:${occurrenceLocator}`
      : identityKey;
    if (usedSourceKeys.has(manifestKey))
      manifestKey = `${identityKey}:occurrence:${source.sha256}:${occurrenceLocator}:${entries.length + 1}`;
    usedSourceKeys.add(manifestKey);
    entries.push({
      sourceKey: manifestKey,
      sourcePath,
      sourceChecksum: source.sha256,
      entryKind,
      decision: effectiveDecision,
      destinationId:
        !sensitiveHold && !duplicateHold && (reused || preserved)
          ? item.reconciliation.destinationId
          : undefined,
      mapping: {
        ...mapping,
        identityKey,
        duplicateIdentity: Boolean(item.duplicateIdentity),
        ...(duplicateHold
          ? {
              duplicateHold: true,
              duplicateHoldReason:
                "duplicate stable identity requires explicit occurrence selection",
            }
          : {}),
        ...(sensitiveHold
          ? {
              sensitiveHold: true,
              sensitiveHoldReason:
                "credential-like source path or title requires explicit owner opt-in",
              existingDestinationId: item.reconciliation?.destinationId ?? null,
            }
          : {}),
      },
    });
  };
  for (const area of preview.areas ?? [])
    add(area, "project-area", { name: area.title, title: area.title });
  for (const project of preview.projects ?? [])
    add(project, "project", {
      name: project.title,
      state: project.status ?? "idea",
      areaSourceKey: project.areaSourceKey,
      parentSourceKey: project.parentSourceKey,
      sourceNoteKey: noteKeyByPath.get(project.contextPath),
      contextPath: project.contextPath ?? null,
      contextChecksum: project.contextChecksum ?? null,
    });
  for (const group of preview.questGroups ?? [])
    add(
      group,
      "quest-group",
      {
        title: group.prefix,
        memberTaskKeys: group.memberTaskKeys ?? [],
        projectSourceKey: group.projectSourceKey ?? null,
      },
      group.status === "approved" ? "create" : "unresolved",
    );
  for (const task of preview.tasks ?? [])
    add(
      task,
      "quest",
      {
        title: task.title,
        status: task.checked ? "done" : "ready",
        projectSourceKey: task.projectSourceKey,
        sourceNoteKey: noteKeyByPath.get(task.sourcePath),
        blockedReason: null,
        targetStartDate: task.targetStartDate ?? null,
        targetEndDate: task.dueDate ?? null,
        createdAt: task.createdDate ?? null,
        prerequisiteSourceKeys: task.blockedBySourceKey
          ? [task.blockedBySourceKey]
          : [],
        groupSourceKey: task.groupSourceKey ?? null,
        promotion: task.promotion ?? "none",
      },
      task.promotion === "review-promotion" ? "unresolved" : "create",
    );
  for (const note of preview.notes ?? []) {
    if (note.disposition === "source-only") continue;
    if (note.archived && !includeArchived && !note.sensitiveReview) continue;
    if (
      note.disposition === undefined &&
      /^(?:templates|scripts|(?:01|02|03) - |11 - dashboards(?:\/|$))/iu.test(
        note.path,
      )
    )
      continue;
    const metadata = noteMetadata(note);
    add(note, "note", {
      title: note.title,
      status: note.archived ? "archived" : "active",
      tags: metadata.tags,
      aliases: metadata.aliases,
      sourceProperties: metadata.properties,
      createdAt: metadata.createdAt,
      originalUrl: metadata.originalUrl,
      classification: {
        subtypes: note.subtypes ?? [],
        disposition: note.disposition ?? "candidate",
        archived: Boolean(note.archived),
      },
      editPolicy: "preserve-owner-body-title-status-merge-tags",
    });
  }
  for (const review of preview.reviews ?? [])
    add(
      review,
      "review",
      {
        title: review.title,
        body: review.rawTitle ?? review.title,
        sourceNoteKey: noteKeyByPath.get(review.sourcePath),
        reviewId: review.reconciliation?.reviewId ?? null,
        reviewState: review.reconciliation?.state ?? "pending",
        canonicalNoteId: review.reconciliation?.canonicalNoteId ?? null,
      },
      review.reconciliation?.status === "preserved-deleted" ? "skip" : "create",
    );
  const sourceFingerprint = preview.source?.fingerprint;
  if (!HASH.test(sourceFingerprint ?? ""))
    fail("preview-source-fingerprint-missing");
  const manifestChecksum = checksum(preview.sourceFiles ?? []);
  const contract = {
    sourceFingerprint,
    manifestChecksum,
    planChecksum: "0".repeat(64),
    batchId,
  };
  const base = {
    format: HQ_MIGRATION_FORMAT,
    version: 1,
    status: "preview",
    writerAuthorized: false,
    batchId,
    contract,
    entries,
  };
  contract.planChecksum = planChecksum(base);
  return { ...base, contract };
}

/** Mark a preview as approved while binding the exact entry list to its checksum. */
export function approveHqMigrationPlan(plan) {
  if (!plan || plan.format !== HQ_MIGRATION_FORMAT) fail("invalid-plan-format");
  const approved = { ...plan, status: "approved", writerAuthorized: true };
  const contract = { ...approved.contract, planChecksum: "0".repeat(64) };
  return {
    ...approved,
    contract: {
      ...approved.contract,
      planChecksum: planChecksum({ ...approved, contract }),
    },
  };
}

/** Apply explicit owner decisions to review-held source entries. */
export function applyHqMigrationDecisions(plan, decisions) {
  if (
    !plan ||
    plan.format !== HQ_MIGRATION_FORMAT ||
    !decisions ||
    typeof decisions !== "object" ||
    Array.isArray(decisions)
  )
    fail("invalid-decision-set");
  const selectedKeys = new Set(plan.entries.map((entry) => entry.sourceKey));
  if (Object.keys(decisions).some((key) => !selectedKeys.has(key)))
    fail("unknown-owner-decision-source");
  const entries = plan.entries.map((entry) => {
    if (!Object.hasOwn(decisions, entry.sourceKey)) return entry;
    const decision = decisions[entry.sourceKey];
    if (
      !decision ||
      (typeof decision !== "string" && typeof decision !== "object")
    )
      fail("invalid-owner-decision");
    const next = typeof decision === "string" ? { decision } : decision;
    if (!["create", "reuse", "skip", "unresolved"].includes(next.decision))
      fail("invalid-owner-decision");
    if (
      Object.keys(next).some(
        (key) =>
          !["decision", "destinationId", "mapping", "promoteTo"].includes(key),
      )
    )
      fail("invalid-owner-decision-field");
    if (
      next.mapping &&
      (typeof next.mapping !== "object" || Array.isArray(next.mapping))
    )
      fail("invalid-owner-mapping");
    const mapping = { ...entry.mapping, ...next.mapping };
    const promotion =
      next.promoteTo ??
      (["quest", "project"].includes(next.mapping?.promotion)
        ? next.mapping.promotion
        : null);
    let entryKind = entry.entryKind;
    if (promotion) {
      if (
        entryKind !== "quest" ||
        !["task", "quest", "project"].includes(promotion) ||
        !["create", "reuse"].includes(next.decision)
      )
        fail("invalid-task-promotion");
      entryKind = { task: "quest", quest: "quest-group", project: "project" }[
        promotion
      ];
      mapping.promotion = promotion;
      if (
        promotion === "project" &&
        mapping.projectSourceKey &&
        !mapping.parentSourceKey
      )
        mapping.parentSourceKey = mapping.projectSourceKey;
    }
    const merged = {
      ...entry,
      entryKind,
      decision: next.decision,
      destinationId:
        next.destinationId ??
        (entryKind === entry.entryKind ? entry.destinationId : null),
      mapping,
    };
    if (
      !merged.destinationId &&
      ["create", "reuse"].includes(merged.decision) &&
      merged.mapping?.existingDestinationId
    )
      merged.destinationId = merged.mapping.existingDestinationId;
    return merged;
  });
  const approvedGroups = entries.filter(
    (entry) =>
      entry.entryKind === "quest-group" &&
      ["create", "reuse"].includes(entry.decision),
  );
  const groupedEntries = entries.map((entry) => {
    if (entry.entryKind !== "quest") return entry;
    const group = approvedGroups.find(
      (candidate) =>
        Array.isArray(candidate.mapping.memberTaskKeys) &&
        candidate.mapping.memberTaskKeys.includes(
          entry.mapping.identityKey ?? entry.sourceKey,
        ),
    );
    return group
      ? {
          ...entry,
          mapping: { ...entry.mapping, groupSourceKey: group.sourceKey },
        }
      : entry;
  });
  const next = {
    ...plan,
    entries: groupedEntries,
    status: "preview",
    writerAuthorized: false,
    contract: { ...plan.contract, planChecksum: "0".repeat(64) },
  };
  return {
    ...next,
    contract: { ...next.contract, planChecksum: planChecksum(next) },
  };
}

async function hasTable(tx, table) {
  const rows =
    await tx`SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=${table}`;
  return rows.length > 0;
}
async function columns(tx, table) {
  const rows =
    await tx`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=${table}`;
  return new Set(rows.map((row) => String(row.column_name)));
}
async function readRow(tx, table, id) {
  const [row] = await tx.unsafe(
    `SELECT to_jsonb(t) AS data FROM "${table}" t WHERE t.id=$1 AND t.owner_key='local'`,
    [id],
  );
  return row?.data ?? null;
}
function textBody(bytes) {
  if (!bytes) return "";
  const body = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  if (body.includes("\0")) fail("source-text-nul");
  return body;
}
function dateValue(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}(?:T[^\s]+)?$/u.test(value.trim())
  )
    return null;
  return value.trim();
}
async function insertDynamic(tx, table, values) {
  const available = await columns(tx, table);
  const selected = Object.entries(values).filter(
    ([key, value]) => available.has(key) && value !== undefined,
  );
  if (!selected.length)
    fail(`destination-table-has-no-writable-columns:${table}`);
  const names = selected
      .map(([key]) => `"${key.replaceAll('"', '""')}"`)
      .join(", "),
    placeholders = selected.map((_, index) => `$${index + 1}`).join(", ");
  await tx.unsafe(
    `INSERT INTO "${table.replaceAll('"', '""')}" (${names}) VALUES (${placeholders})`,
    selected.map(([, value]) => value),
  );
}

async function upsertArea(tx, entry) {
  if (!(await hasTable(tx, "project_areas"))) return null;
  const id = stableDestination("project-area", entry),
    map = entry.mapping,
    existing = await readRow(tx, "project_areas", id);
  if (!existing && entry.decision === "reuse") fail("reused-area-missing");
  if (existing) return { row: existing, result: "unchanged" };
  const now = new Date();
  await insertDynamic(tx, "project_areas", {
    id,
    owner_key: "local",
    request_id: destinationId(
      "request",
      `${entry.sourceKey}:${entry.sequence}`,
    ),
    name: map.name ?? map.title ?? entry.sourceKey,
    title: map.title ?? map.name ?? entry.sourceKey,
    description: map.description ?? "",
    created_at: now,
    updated_at: now,
    version: 1,
  });
  return { row: await readRow(tx, "project_areas", id), result: "created" };
}

async function upsertProject(tx, entry, ids) {
  const id = stableDestination("project", entry),
    map = entry.mapping,
    existing = await readRow(tx, "projects", id);
  if (!existing && entry.decision === "reuse") fail("reused-project-missing");
  if (!existing) {
    const now = new Date();
    await insertDynamic(tx, "projects", {
      id,
      owner_key: "local",
      request_id: destinationId(
        "request",
        `${entry.sourceKey}:${entry.sequence}`,
      ),
      name: map.name ?? map.title ?? entry.sourceKey,
      description: map.description ?? "",
      state: map.state ?? "idea",
      last_decision: map.lastDecision ?? "",
      next_action: map.nextAction ?? "",
      created_at: now,
      updated_at: now,
      version: 1,
    });
  }
  ids.set(entry.sourceKey, id);
  return {
    row: await readRow(tx, "projects", id),
    result: existing ? "unchanged" : "created",
  };
}

async function upsertGroup(tx, entry, ids) {
  if (!(await hasTable(tx, "quest_groups"))) return null;
  const id = stableDestination("quest-group", entry),
    map = entry.mapping,
    existing = await readRow(tx, "quest_groups", id);
  if (!existing && entry.decision === "reuse")
    fail("reused-quest-group-missing");
  if (!existing) {
    const now = new Date();
    await insertDynamic(tx, "quest_groups", {
      id,
      owner_key: "local",
      request_id: destinationId(
        "request",
        `${entry.sourceKey}:${entry.sequence}`,
      ),
      project_id: ids.get(map.projectSourceKey) ?? map.projectId ?? null,
      title: map.title ?? map.name ?? entry.sourceKey,
      notes: map.notes ?? "",
      created_at: now,
      updated_at: now,
      version: 1,
    });
  }
  ids.set(entry.sourceKey, id);
  return {
    row: await readRow(tx, "quest_groups", id),
    result: existing ? "unchanged" : "created",
  };
}

async function upsertQuest(tx, entry, ids) {
  const id = stableDestination("quest", entry),
    map = entry.mapping,
    existing = await readRow(tx, "quests", id);
  if (!existing && entry.decision === "reuse") fail("reused-quest-missing");
  if (!existing) {
    const now = new Date();
    await insertDynamic(tx, "quests", {
      id,
      owner_key: "local",
      request_id: destinationId(
        "request",
        `${entry.sourceKey}:${entry.sequence}`,
      ),
      project_id: ids.get(map.projectSourceKey) ?? map.projectId ?? null,
      title: map.title ?? map.name ?? entry.sourceKey,
      notes: map.notes ?? "",
      status: map.status ?? "ready",
      blocked_reason: map.blockedReason ?? null,
      target_start_date: dateValue(map.targetStartDate),
      target_end_date: dateValue(map.targetEndDate),
      source_item_id: map.sourceItemId ?? null,
      quest_group_id: ids.get(map.groupSourceKey) ?? map.questGroupId ?? null,
      created_at: dateValue(map.createdAt) ?? now,
      updated_at: now,
      version: 1,
    });
  }
  ids.set(entry.sourceKey, id);
  return {
    row: await readRow(tx, "quests", id),
    result: existing ? "unchanged" : "created",
  };
}

async function upsertNote(tx, entry, snapshot) {
  const id = stableDestination("note", entry),
    existing = await readRow(tx, "content_items", id);
  const bytes = await readVerified(snapshot, entry);
  if (!existing && entry.decision === "reuse") fail("reused-note-missing");
  if (existing) {
    if (
      bytes &&
      existing.original_body != null &&
      createHash("sha256")
        .update(String(existing.original_body), "utf8")
        .digest("hex") !== entry.sourceChecksum.toLowerCase()
    )
      fail("reused-note-source-mismatch");
    const available = await columns(tx, "content_items");
    const map = entry.mapping;
    const existingTags = Array.isArray(existing.tags) ? existing.tags : [];
    const incomingTags = Array.isArray(map.tags) ? map.tags : [];
    const mergedTags = [...new Set([...existingTags, ...incomingTags])].slice(
      0,
      12,
    );
    const updates = [];
    if (
      available.has("tags") &&
      JSON.stringify(existingTags) !== JSON.stringify(mergedTags)
    )
      updates.push(["tags", mergedTags]);
    if (
      available.has("original_url") &&
      !existing.original_url &&
      map.originalUrl
    )
      updates.push(["original_url", map.originalUrl]);
    if (updates.length) {
      for (const [column, value] of updates)
        await tx.unsafe(
          `UPDATE content_items SET "${column}"=$1, updated_at=now(), version=version+1 WHERE id=$2 AND owner_key='local' AND version=$3`,
          [value, id, existing.version],
        );
      return {
        row: await readRow(tx, "content_items", id),
        result: "enriched",
      };
    }
    return { row: existing, result: "unchanged" };
  }
  const body = textBody(bytes),
    map = entry.mapping,
    now = new Date();
  await insertDynamic(tx, "content_items", {
    id,
    owner_key: "local",
    request_id: destinationId(
      "request",
      `${entry.sourceKey}:${entry.sequence}`,
    ),
    kind: "Note",
    title: map.title ?? path.posix.basename(entry.sourcePath, ".md"),
    body,
    original_body: body,
    original_url: map.originalUrl ?? null,
    tags: Array.isArray(map.tags) ? map.tags : [],
    status: map.status ?? "active",
    captured_at: now,
    created_at: dateValue(map.createdAt) ?? now,
    updated_at: now,
    version: 1,
  });
  return { row: await readRow(tx, "content_items", id), result: "created" };
}

async function upsertReview(tx, entry, snapshot) {
  const id = stableDestination("review", entry),
    existing = await readRow(tx, "content_items", id);
  if (!existing && entry.decision === "reuse") fail("reused-review-missing");
  // A reviewed destination is immutable to a later batch. Relationship
  // creation below is reserved for a genuinely new review row.
  if (existing) return { row: existing, result: "unchanged" };
  const source = await readVerified(snapshot, entry),
    map = entry.mapping,
    now = new Date();
  let row = existing;
  if (!row) {
    const sourceText = textBody(source),
      title = map.title ?? path.posix.basename(entry.sourcePath, ".md");
    await insertDynamic(tx, "content_items", {
      id,
      owner_key: "local",
      request_id: destinationId(
        "request",
        `${entry.sourceKey}:${entry.sequence}`,
      ),
      kind: "Review",
      title,
      body: map.body ?? title,
      original_body: sourceText,
      original_url: map.originalUrl ?? null,
      tags: ["subtype:review"],
      captured_at: now,
      created_at: now,
      updated_at: now,
      version: 1,
    });
    row = await readRow(tx, "content_items", id);
  }
  if (
    (await hasTable(tx, "movement_review_items")) &&
    (await hasTable(tx, "review_collections"))
  ) {
    const sourceId = `hq:${entry.sourcePath}`,
      collectionRequest = "a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7";
    await tx`INSERT INTO movement_review_sources (id, owner_key, source_id, source_checksum, source_version, source_path, source_name) VALUES (${destinationId("review-source", sourceId)}, 'local', ${sourceId}, ${entry.sourceChecksum}, 1, ${entry.sourcePath}, ${path.posix.basename(entry.sourcePath)}) ON CONFLICT (owner_key, source_id, source_checksum, source_version) DO NOTHING`;
    const [collection] =
      await tx`SELECT id FROM review_collections WHERE owner_key='local' AND request_id=${collectionRequest} AND status='active' FOR UPDATE`;
    const collectionId =
      collection?.id ?? destinationId("review-collection", collectionRequest);
    if (!collection)
      await tx`INSERT INTO review_collections (id, owner_key, request_id, name, status, version, created_at, updated_at) VALUES (${collectionId}, 'local', ${collectionRequest}, 'Movement Review', 'active', 1, ${now}, ${now})`;
    const reviewItemId = destinationId("review-item", entry.sourceKey);
    const [reviewItem] =
      await tx`SELECT id, state, version FROM movement_review_items WHERE owner_key='local' AND content_item_id=${id} FOR UPDATE`;
    if (!reviewItem) {
      await tx`INSERT INTO movement_review_items (id, owner_key, content_item_id, source_id, source_checksum, source_version, occurrence_key, position, raw_text, checked, unresolved_reference, state) VALUES (${reviewItemId}, 'local', ${id}, ${sourceId}, ${entry.sourceChecksum}, 1, ${entry.sourceKey}, ${entry.sequence}, ${map.title ?? entry.sourceKey}, false, false, 'pending')`;
      await tx`INSERT INTO review_collection_members (id, owner_key, collection_id, item_id, position, item_version, item_status, member_status, decision, version, created_at, updated_at) VALUES (${destinationId("review-member", entry.sourceKey)}, 'local', ${collectionId}, ${id}, ${entry.sequence}, 1, 'active', 'active', 'pending', 1, ${now}, ${now}) ON CONFLICT DO NOTHING`;
    }
  }
  return { row, result: existing ? "unchanged" : "created" };
}

async function applyEntry(tx, entry, context) {
  if (entry.decision === "unresolved" || entry.decision === "skip")
    return {
      row: null,
      result: "unresolved",
      reason: entry.reasonCode ?? "review-required",
    };
  const { ids, snapshot } = context;
  if (entry.entryKind === "project-area") return upsertArea(tx, entry);
  if (entry.entryKind === "project") return upsertProject(tx, entry, ids);
  if (entry.entryKind === "quest-group") return upsertGroup(tx, entry, ids);
  if (entry.entryKind === "quest") return upsertQuest(tx, entry, ids);
  if (entry.entryKind === "note") return upsertNote(tx, entry, snapshot);
  if (entry.entryKind === "link")
    return { row: null, result: "unresolved", reason: "link-adapter-pending" };
  if (entry.entryKind === "review") return upsertReview(tx, entry, snapshot);
  if (entry.entryKind === "weekly") {
    const map = entry.mapping;
    if (!(await hasTable(tx, "weekly_quest_memberships")))
      return { row: null, result: "unresolved", reason: "weekly-unavailable" };
    const taskId = ids.get(map.taskSourceKey) ?? map.taskId ?? null,
      groupId = ids.get(map.groupSourceKey) ?? map.groupId ?? null,
      reviewId = ids.get(map.reviewSourceKey) ?? map.reviewItemId ?? null;
    if (
      !map.weekStart ||
      [taskId, groupId, reviewId].filter(Boolean).length !== 1
    )
      return {
        row: null,
        result: "unresolved",
        reason: "invalid-weekly-target",
      };
    await tx`INSERT INTO weekly_quest_memberships (owner_key, week_start, position, quest_id, quest_group_id, review_item_id) VALUES ('local', ${map.weekStart}, ${Number(map.position ?? 0)}, ${taskId}, ${groupId}, ${reviewId}) ON CONFLICT DO NOTHING`;
    const [row] =
      await tx`SELECT to_jsonb(w) AS data FROM weekly_quest_memberships w WHERE owner_key='local' AND week_start=${map.weekStart} AND position=${Number(map.position ?? 0)}`;
    return { row: row?.data ?? null, result: "created" };
  }
  fail("unsupported-entry-kind");
}

async function patchProjectLinks(tx, entries, ids, createdSources, batchId) {
  const available = await columns(tx, "projects");
  for (const entry of entries.filter(
    (item) =>
      item.entryKind === "project" &&
      (item.decision === "create" || item.decision === "reuse"),
  )) {
    const id = ids.get(entry.sourceKey),
      map = entry.mapping;
    if (!id) continue;
    const [current] =
      await tx`SELECT * FROM projects WHERE id=${id} AND owner_key='local' FOR UPDATE`;
    if (!current) continue;
    const updates = [];
    if (
      available.has("parent_project_id") &&
      map.parentSourceKey &&
      ids.has(map.parentSourceKey) &&
      current.parent_project_id == null
    )
      updates.push(["parent_project_id", ids.get(map.parentSourceKey)]);
    if (
      available.has("area_id") &&
      map.areaSourceKey &&
      ids.has(map.areaSourceKey) &&
      current.area_id == null
    )
      updates.push(["area_id", ids.get(map.areaSourceKey)]);
    if (!updates.length) continue;
    const ledger =
      await tx`SELECT id, created_by_batch, before_snapshot FROM hq_migration_entries WHERE batch_id=${batchId} AND source_key=${entry.sourceKey} FOR UPDATE`;
    if (ledger[0] && !ledger[0].before_snapshot)
      await tx`UPDATE hq_migration_entries SET before_snapshot=${tx.json(await readRow(tx, "projects", id))} WHERE id=${ledger[0].id}`;
    const assignments = updates
      .map(([column], index) => `"${column}"=$${index + 1}`)
      .join(", ");
    await tx.unsafe(
      `UPDATE projects SET ${assignments}, updated_at=now(), version=version+1 WHERE id=$${updates.length + 1} AND owner_key='local'`,
      [...updates.map(([, value]) => value), id],
    );
    if (ledger[0] && !createdSources.has(entry.sourceKey))
      await tx`UPDATE hq_migration_entries SET status='committed', mutated_by_batch=true, updated_at=now() WHERE id=${ledger[0].id}`;
  }
}

async function effectSnapshot(tx, kind, key) {
  if (
    kind === "project-library" &&
    (await hasTable(tx, "project_library_items"))
  ) {
    const [row] =
      await tx`SELECT to_jsonb(r) AS data FROM project_library_items r WHERE project_id=${key.projectId} AND item_id=${key.itemId}`;
    return row?.data ?? null;
  }
  if (kind === "quest-library" && (await hasTable(tx, "quest_library_items"))) {
    const [row] =
      await tx`SELECT to_jsonb(r) AS data FROM quest_library_items r WHERE quest_id=${key.questId} AND item_id=${key.itemId}`;
    return row?.data ?? null;
  }
  if (
    kind === "quest-prerequisite" &&
    (await hasTable(tx, "quest_prerequisites"))
  ) {
    const [row] =
      await tx`SELECT to_jsonb(r) AS data FROM quest_prerequisites r WHERE id=${key.id} AND owner_key='local'`;
    return row?.data ?? null;
  }
  if (
    kind === "weekly-membership" &&
    (await hasTable(tx, "weekly_quest_memberships"))
  ) {
    const [row] =
      await tx`SELECT to_jsonb(r) AS data FROM weekly_quest_memberships r WHERE owner_key='local' AND week_start=${key.weekStart} AND position=${Number(key.position)}`;
    return row?.data ?? null;
  }
  if (kind === "review-item" && (await hasTable(tx, "movement_review_items"))) {
    const [row] =
      await tx`SELECT to_jsonb(r) AS data FROM movement_review_items r WHERE owner_key='local' AND content_item_id=${key.contentItemId}`;
    return row?.data ?? null;
  }
  if (
    kind === "review-member" &&
    (await hasTable(tx, "review_collection_members"))
  ) {
    const [row] =
      await tx`SELECT to_jsonb(r) AS data FROM review_collection_members r WHERE owner_key='local' AND collection_id=${key.collectionId} AND item_id=${key.itemId}`;
    return row?.data ?? null;
  }
  if (
    kind === "review-source" &&
    (await hasTable(tx, "movement_review_sources"))
  ) {
    const [row] =
      await tx`SELECT to_jsonb(r) AS data FROM movement_review_sources r WHERE owner_key='local' AND id=${key.id}`;
    return row?.data ?? null;
  }
  return null;
}

async function recordEffect(tx, batchId, sourceKey, kind, key, before, after) {
  await tx`
    INSERT INTO hq_migration_effects
      (id, batch_id, source_key, effect_kind, effect_key, before_snapshot, after_snapshot, created_by_batch)
    VALUES
      (${destinationId("hq-effect", `${batchId}:${sourceKey}:${kind}:${canonicalJson(key)}`)},
       ${batchId}, ${sourceKey}, ${kind}, ${tx.json(key)}, ${before ? tx.json(before) : null},
       ${after ? tx.json(after) : null}, ${before === null && after !== null})
    ON CONFLICT (batch_id, effect_kind, effect_key) DO NOTHING
  `;
}

async function patchRelationships(tx, entries, ids, batchId, createdSources) {
  const now = new Date();
  for (const entry of entries.filter((item) =>
    createdSources.has(item.sourceKey),
  )) {
    const map = entry.mapping ?? {};
    const destination = ids.get(entry.sourceKey);
    const sourceItem = map.sourceNoteKey ? ids.get(map.sourceNoteKey) : null;
    if (
      entry.entryKind === "project" &&
      destination &&
      sourceItem &&
      (await hasTable(tx, "project_library_items"))
    ) {
      const key = { projectId: destination, itemId: sourceItem },
        before = await effectSnapshot(tx, "project-library", key);
      await tx`INSERT INTO project_library_items (project_id, item_id, created_at) VALUES (${destination}, ${sourceItem}, ${now}) ON CONFLICT DO NOTHING`;
      await recordEffect(
        tx,
        batchId,
        entry.sourceKey,
        "project-library",
        key,
        before,
        await effectSnapshot(tx, "project-library", key),
      );
    }
    if (
      entry.entryKind === "quest" &&
      destination &&
      sourceItem &&
      (await hasTable(tx, "quest_library_items"))
    ) {
      const key = { questId: destination, itemId: sourceItem },
        before = await effectSnapshot(tx, "quest-library", key);
      await tx`INSERT INTO quest_library_items (quest_id, item_id, created_at) VALUES (${destination}, ${sourceItem}, ${now}) ON CONFLICT DO NOTHING`;
      await recordEffect(
        tx,
        batchId,
        entry.sourceKey,
        "quest-library",
        key,
        before,
        await effectSnapshot(tx, "quest-library", key),
      );
      if (await columns(tx, "quests").then((set) => set.has("source_item_id")))
        await tx`UPDATE quests SET source_item_id=${sourceItem} WHERE id=${destination} AND owner_key='local' AND source_item_id IS NULL AND NOT EXISTS (SELECT 1 FROM quests other WHERE other.owner_key='local' AND other.source_item_id=${sourceItem})`;
    }
    if (
      entry.entryKind === "quest" &&
      destination &&
      Array.isArray(map.prerequisiteSourceKeys) &&
      map.prerequisiteSourceKeys.length
    ) {
      const projectId = map.projectSourceKey
        ? ids.get(map.projectSourceKey)
        : null;
      for (const prerequisiteSourceKey of map.prerequisiteSourceKeys) {
        const prerequisiteId = ids.get(prerequisiteSourceKey);
        if (!projectId || !prerequisiteId || prerequisiteId === destination)
          continue;
        const key = {
            id: destinationId(
              "prerequisite",
              `${batchId}:${entry.sourceKey}:${prerequisiteSourceKey}`,
            ),
          },
          before = await effectSnapshot(tx, "quest-prerequisite", key);
        await tx`INSERT INTO quest_prerequisites (id, owner_key, request_id, project_id, quest_id, prerequisite_quest_id, version, created_at) VALUES (${key.id}, 'local', ${destinationId("request", `${batchId}:${entry.sourceKey}:${prerequisiteSourceKey}`)}, ${projectId}, ${destination}, ${prerequisiteId}, 1, ${now}) ON CONFLICT DO NOTHING`;
        await recordEffect(
          tx,
          batchId,
          entry.sourceKey,
          "quest-prerequisite",
          key,
          before,
          await effectSnapshot(tx, "quest-prerequisite", key),
        );
      }
    }
  }
}

// Group membership can be approved after the Tasks already exist. Resolve all
// source IDs in this second pass, then fill only a null quest_group_id. An
// owner-assigned group is durable user state: leave it untouched and mark the
// entry for review instead of silently replacing it.
async function patchQuestGroups(tx, entries, ids, batchId) {
  if (!(await hasTable(tx, "quest_groups"))) return { conflicts: 0 };
  const questColumns = await columns(tx, "quests");
  if (!questColumns.has("quest_group_id")) return { conflicts: 0 };
  let conflicts = 0;
  for (const entry of entries.filter(
    (item) =>
      ["create", "reuse"].includes(item.decision) &&
      item.entryKind === "quest" &&
      (item.mapping?.groupSourceKey || item.mapping?.questGroupId),
  )) {
    const questId = ids.get(entry.sourceKey) ?? entry.destinationId;
    const groupId =
      (entry.mapping?.groupSourceKey
        ? ids.get(entry.mapping.groupSourceKey)
        : null) ??
      entry.mapping?.questGroupId ??
      null;
    const [quest] = questId
      ? await tx`SELECT * FROM quests WHERE id=${questId} AND owner_key='local' FOR UPDATE`
      : [];
    if (!quest) continue;
    if (!groupId) {
      conflicts += 1;
      await tx`UPDATE hq_migration_entries SET status='unresolved', reason_code='quest-group-unmapped', updated_at=now() WHERE batch_id=${batchId} AND source_key=${entry.sourceKey}`;
      continue;
    }
    const [group] =
      await tx`SELECT id, project_id FROM quest_groups WHERE id=${groupId} AND owner_key='local'`;
    if (!group) {
      conflicts += 1;
      await tx`UPDATE hq_migration_entries SET status='unresolved', reason_code='quest-group-unmapped', updated_at=now() WHERE batch_id=${batchId} AND source_key=${entry.sourceKey}`;
      continue;
    }
    if (quest.quest_group_id != null) {
      if (String(quest.quest_group_id) !== String(groupId)) {
        conflicts += 1;
        await tx`UPDATE hq_migration_entries SET status='unresolved', reason_code='quest-group-conflict', updated_at=now() WHERE batch_id=${batchId} AND source_key=${entry.sourceKey}`;
      }
      continue;
    }
    const ledger =
      await tx`SELECT id, before_snapshot FROM hq_migration_entries WHERE batch_id=${batchId} AND source_key=${entry.sourceKey} FOR UPDATE`;
    if (ledger[0] && !ledger[0].before_snapshot)
      await tx`UPDATE hq_migration_entries SET before_snapshot=${tx.json(quest)} WHERE id=${ledger[0].id}`;
    await tx`UPDATE quests SET quest_group_id=${groupId}, updated_at=now(), version=version+1 WHERE id=${quest.id} AND owner_key='local' AND quest_group_id IS NULL`;
    if (ledger[0])
      await tx`UPDATE hq_migration_entries SET status='committed', mutated_by_batch=true, updated_at=now() WHERE id=${ledger[0].id}`;
  }
  return { conflicts };
}

export async function applyHqMigration(sql, plan, { snapshot = null } = {}) {
  const reviewed = validateHqPlan(plan),
    contract = reviewed.contract;
  const batchId = reviewed.batchId ?? contract.batchId;
  if (!UUID.test(batchId ?? "")) fail("invalid-batch-id");
  return sql.begin("isolation level serializable", async (tx) => {
    const [batch] = await tx`
      INSERT INTO hq_migration_batches (id, source_fingerprint, manifest_checksum, plan_checksum, expected_counts)
      VALUES (${batchId}, ${contract.sourceFingerprint}, ${contract.manifestChecksum}, ${contract.planChecksum}, ${tx.json(reviewed.counts ?? {})})
      ON CONFLICT (id) DO UPDATE SET updated_at=now() RETURNING *
    `;
    if (
      batch.source_fingerprint !== contract.sourceFingerprint ||
      batch.manifest_checksum !== contract.manifestChecksum ||
      batch.plan_checksum !== contract.planChecksum
    )
      fail("hq-batch-plan-mismatch");
    if (batch.state === "applied")
      return { mode: "replay", batchId, counts: batch.actual_counts };
    for (const entry of reviewed.entries) {
      await tx`
        INSERT INTO hq_migration_entries
          (id, batch_id, sequence, source_key, source_path, source_checksum, entry_kind, destination_id, decision, mapping)
        VALUES (${destinationId("hq-entry", `${batchId}:${entry.sourceKey}`)}, ${batchId}, ${entry.sequence}, ${entry.sourceKey}, ${entry.sourcePath}, ${entry.sourceChecksum}, ${entry.entryKind}, ${entry.destinationId ?? null}, ${entry.decision}, ${tx.json(stripUndefined(sanitizedEntryMapping(entry)))})
        ON CONFLICT (batch_id, source_key) DO NOTHING
      `;
    }
    const ids = new Map(),
      counts = {},
      createdSources = new Set();
    for (const entry of reviewed.entries) {
      const [ledger] =
        await tx`SELECT * FROM hq_migration_entries WHERE batch_id=${batchId} AND source_key=${entry.sourceKey} FOR UPDATE`;
      if (
        !ledger ||
        ledger.source_path !== entry.sourcePath ||
        ledger.source_checksum !== entry.sourceChecksum ||
        ledger.entry_kind !== entry.entryKind ||
        ledger.decision !== entry.decision ||
        canonicalJson(ledger.mapping) !==
          canonicalJson(sanitizedEntryMapping(entry))
      )
        fail("hq-entry-plan-mismatch");
      if (ledger.status === "committed" || ledger.status === "unchanged") {
        if (ledger.destination_id)
          ids.set(entry.sourceKey, String(ledger.destination_id));
        if (ledger.created_by_batch) createdSources.add(entry.sourceKey);
        counts[entry.entryKind] = (counts[entry.entryKind] ?? 0) + 1;
        continue;
      }
      const before = await currentSnapshot(tx, ledger);
      const reviewRelationKeys =
        entry.entryKind === "review"
          ? [
              [
                "review-source",
                {
                  id: destinationId("review-source", `hq:${entry.sourcePath}`),
                },
              ],
              ["review-item", { contentItemId: entry.destinationId }],
              [
                "review-member",
                {
                  collectionId: destinationId(
                    "review-collection",
                    "a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7",
                  ),
                  itemId: entry.destinationId,
                },
              ],
            ]
          : [];
      const reviewRelationBefore = new Map();
      for (const [kind, key] of reviewRelationKeys)
        reviewRelationBefore.set(kind, await effectSnapshot(tx, kind, key));
      await tx`UPDATE hq_migration_entries SET before_snapshot=${before ? tx.json(before) : null}, created_by_batch=false, mutated_by_batch=false, updated_at=now() WHERE id=${ledger.id}`;
      const result = await applyEntry(tx, entry, { batchId, ids, snapshot });
      const status =
        result.result === "created" || result.result === "enriched"
          ? "committed"
          : result.result;
      const after = result.row,
        receipt = checksum({
          batchId,
          sequence: entry.sequence,
          status,
          after,
        });
      await tx`
        UPDATE hq_migration_entries
        SET status=${status}, destination_id=${entry.destinationId}, before_snapshot=${before ? tx.json(before) : null}, after_snapshot=${after ? tx.json(after) : null}, created_by_batch=${result.result === "created"}, mutated_by_batch=${result.result === "enriched"}, reason_code=${result.reason ?? null}, receipt_checksum=${receipt}, updated_at=now()
        WHERE id=${ledger.id}
      `;
      if (entry.destinationId) ids.set(entry.sourceKey, entry.destinationId);
      if (result.result === "created") createdSources.add(entry.sourceKey);
      if (entry.entryKind === "weekly" && result.result === "created") {
        const key = {
          weekStart: entry.mapping?.weekStart,
          position: Number(entry.mapping?.position ?? 0),
        };
        await recordEffect(
          tx,
          batchId,
          entry.sourceKey,
          "weekly-membership",
          key,
          before,
          after,
        );
      }
      if (entry.entryKind === "review" && result.result === "created") {
        const sourceId = `hq:${entry.sourcePath}`;
        const collectionId = destinationId(
          "review-collection",
          "a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7",
        );
        for (const [kind, key] of [
          ["review-source", { id: destinationId("review-source", sourceId) }],
          ["review-item", { contentItemId: entry.destinationId }],
          ["review-member", { collectionId, itemId: entry.destinationId }],
        ]) {
          await recordEffect(
            tx,
            batchId,
            entry.sourceKey,
            kind,
            key,
            reviewRelationBefore.get(kind) ?? null,
            await effectSnapshot(tx, kind, key),
          );
        }
      }
      counts[entry.entryKind] = (counts[entry.entryKind] ?? 0) + 1;
    }
    await patchProjectLinks(tx, reviewed.entries, ids, createdSources, batchId);
    await patchRelationships(
      tx,
      reviewed.entries,
      ids,
      batchId,
      createdSources,
    );
    const grouping = await patchQuestGroups(tx, reviewed.entries, ids, batchId);
    if (grouping.conflicts) counts.questGroupReview = grouping.conflicts;
    for (const entry of reviewed.entries.filter(
      (item) =>
        (item.decision === "create" || item.decision === "reuse") &&
        [
          "project",
          "project-area",
          "quest-group",
          "quest",
          "note",
          "review",
        ].includes(item.entryKind),
    )) {
      const ledger =
        await tx`SELECT id, destination_id FROM hq_migration_entries WHERE batch_id=${batchId} AND source_key=${entry.sourceKey}`;
      const table = {
        project: "projects",
        "project-area": "project_areas",
        "quest-group": "quest_groups",
        quest: "quests",
        note: "content_items",
        review: "content_items",
      }[entry.entryKind];
      const after = table
        ? await readRow(tx, table, ids.get(entry.sourceKey))
        : null;
      if (ledger[0])
        await tx`UPDATE hq_migration_entries SET after_snapshot=${after ? tx.json(after) : null}, receipt_checksum=${checksum({ batchId, sequence: entry.sequence, status: "committed", after })}, updated_at=now() WHERE id=${ledger[0].id}`;
    }
    await tx`UPDATE hq_migration_batches SET state='applied', actual_counts=${tx.json(counts)}, applied_at=now(), updated_at=now() WHERE id=${batchId}`;
    return { mode: "applied", batchId, counts };
  });
}

async function currentSnapshot(tx, entry) {
  if (entry.entry_kind === "weekly") {
    const map = entry.mapping ?? {};
    const [row] =
      await tx`SELECT to_jsonb(w) AS data FROM weekly_quest_memberships w WHERE owner_key='local' AND week_start=${map.weekStart} AND position=${Number(map.position ?? 0)}`;
    return row?.data ?? null;
  }
  const table = {
    project: "projects",
    quest: "quests",
    note: "content_items",
    review: "content_items",
    "quest-group": "quest_groups",
    "project-area": "project_areas",
  }[entry.entry_kind];
  if (!table || !entry.destination_id || !(await hasTable(tx, table)))
    return null;
  return readRow(tx, table, entry.destination_id);
}

function effectKeyEquals(effect, kind, key) {
  return (
    effect.effect_kind === kind &&
    canonicalJson(effect.effect_key) === canonicalJson(key)
  );
}

async function hasExternalReferences(
  tx,
  entry,
  ownedIds,
  effects,
  restoredRows,
) {
  const id = entry.destination_id;
  if (!id) return false;
  // An existing row can point to a new destination when this batch filled
  // an empty field. Its exact prior value will be restored before deletion.
  const releases = (row, field) => {
    if (ownedIds.has(String(row.id))) return true;
    const receipt = restoredRows.get(String(row.id));
    return (
      receipt?.before_snapshot?.[field] == null &&
      receipt?.after_snapshot?.[field] === id
    );
  };
  const own = (kind, key) =>
    effects.some(
      (effect) => effect.created_by_batch && effectKeyEquals(effect, kind, key),
    );
  if (entry.entry_kind === "project") {
    const children =
      await tx`SELECT id FROM projects WHERE owner_key='local' AND parent_project_id=${id}`;
    if (children.some((row) => !releases(row, "parent_project_id")))
      return true;
    const quests =
      await tx`SELECT id FROM quests WHERE owner_key='local' AND project_id=${id}`;
    if (quests.some((row) => !ownedIds.has(String(row.id)))) return true;
    const groups =
      await tx`SELECT id FROM quest_groups WHERE owner_key='local' AND project_id=${id}`;
    if (groups.some((row) => !ownedIds.has(String(row.id)))) return true;
    if (await hasTable(tx, "project_library_items")) {
      const links =
        await tx`SELECT project_id,item_id FROM project_library_items WHERE project_id=${id}`;
      if (
        links.some(
          (row) =>
            !own("project-library", {
              projectId: String(row.project_id),
              itemId: String(row.item_id),
            }),
        )
      )
        return true;
    }
  }
  if (entry.entry_kind === "project-area") {
    const projects =
      await tx`SELECT id FROM projects WHERE owner_key='local' AND area_id=${id}`;
    if (projects.some((row) => !releases(row, "area_id"))) return true;
  }
  if (entry.entry_kind === "quest") {
    const prerequisiteRows =
      await tx`SELECT id FROM quest_prerequisites WHERE owner_key='local' AND (quest_id=${id} OR prerequisite_quest_id=${id}) AND removed_at IS NULL`;
    if (
      prerequisiteRows.some(
        (row) => !own("quest-prerequisite", { id: String(row.id) }),
      )
    )
      return true;
    if (await hasTable(tx, "quest_library_items")) {
      const links =
        await tx`SELECT quest_id,item_id FROM quest_library_items WHERE quest_id=${id}`;
      if (
        links.some(
          (row) =>
            !own("quest-library", {
              questId: String(row.quest_id),
              itemId: String(row.item_id),
            }),
        )
      )
        return true;
    }
    if (await hasTable(tx, "weekly_quest_memberships")) {
      const memberships =
        await tx`SELECT week_start,position FROM weekly_quest_memberships WHERE owner_key='local' AND quest_id=${id}`;
      if (
        memberships.some(
          (row) =>
            !own("weekly-membership", {
              weekStart: String(row.week_start),
              position: Number(row.position),
            }),
        )
      )
        return true;
    }
  }
  if (entry.entry_kind === "quest-group") {
    const quests =
      await tx`SELECT id FROM quests WHERE owner_key='local' AND quest_group_id=${id}`;
    if (quests.some((row) => !releases(row, "quest_group_id"))) return true;
    if (await hasTable(tx, "weekly_quest_memberships")) {
      const memberships =
        await tx`SELECT week_start,position FROM weekly_quest_memberships WHERE owner_key='local' AND quest_group_id=${id}`;
      if (
        memberships.some(
          (row) =>
            !own("weekly-membership", {
              weekStart: String(row.week_start),
              position: Number(row.position),
            }),
        )
      )
        return true;
    }
  }
  if (entry.entry_kind === "note" || entry.entry_kind === "review") {
    if (await hasTable(tx, "project_library_items")) {
      const links =
        await tx`SELECT project_id,item_id FROM project_library_items WHERE item_id=${id}`;
      if (
        links.some(
          (row) =>
            !own("project-library", {
              projectId: String(row.project_id),
              itemId: String(row.item_id),
            }),
        )
      )
        return true;
    }
    if (await hasTable(tx, "quest_library_items")) {
      const links =
        await tx`SELECT quest_id,item_id FROM quest_library_items WHERE item_id=${id}`;
      if (
        links.some(
          (row) =>
            !own("quest-library", {
              questId: String(row.quest_id),
              itemId: String(row.item_id),
            }),
        )
      )
        return true;
    }
    const sourceRows =
      await tx`SELECT id FROM quests WHERE owner_key='local' AND source_item_id=${id}`;
    if (sourceRows.some((row) => !ownedIds.has(String(row.id)))) return true;
    if (
      entry.entry_kind === "review" &&
      (await hasTable(tx, "movement_review_items"))
    ) {
      const items =
        await tx`SELECT content_item_id FROM movement_review_items WHERE owner_key='local' AND content_item_id=${id}`;
      if (
        items.some(
          (row) =>
            !own("review-item", { contentItemId: String(row.content_item_id) }),
        )
      )
        return true;
    }
    if (
      entry.entry_kind === "review" &&
      (await hasTable(tx, "review_collection_members"))
    ) {
      const members =
        await tx`SELECT collection_id,item_id FROM review_collection_members WHERE owner_key='local' AND item_id=${id}`;
      if (
        members.some(
          (row) =>
            !own("review-member", {
              collectionId: String(row.collection_id),
              itemId: String(row.item_id),
            }),
        )
      )
        return true;
    }
  }
  return false;
}

async function restoreSnapshot(tx, table, id, snapshot) {
  if (!snapshot || typeof snapshot !== "object")
    fail("missing-before-snapshot");
  const available = await columns(tx, table);
  const restoredColumns = Object.keys(snapshot)
    .filter((key) => key !== "id" && key !== "owner_key" && available.has(key))
    .map((key) => `"${key.replaceAll('"', '""')}"`);
  if (!restoredColumns.length) fail("missing-snapshot-columns");
  const tableName = `"${table.replaceAll('"', '""')}"`;
  const assignments = restoredColumns
    .map((column) => `${column}=snapshot_row.${column}`)
    .join(", ");
  // PostgreSQL decodes the saved composite record so native column values
  // retain their precision instead of passing through JavaScript Date.
  await tx.unsafe(
    `UPDATE ${tableName} AS destination SET ${assignments}
     FROM jsonb_populate_record(NULL::${tableName}, $1::text::jsonb) AS snapshot_row
     WHERE destination.id=$2 AND destination.owner_key='local'`,
    [JSON.stringify(snapshot), id],
  );
  if (canonicalJson(await readRow(tx, table, id)) !== canonicalJson(snapshot))
    fail("rollback-snapshot-mismatch");
}

/** Revert only records that still match this batch's after-snapshot. */
export async function rollbackHqMigration(sql, batchId) {
  if (!UUID.test(batchId ?? "")) fail("invalid-batch-id");
  return sql.begin("isolation level serializable", async (tx) => {
    const [batch] =
      await tx`SELECT * FROM hq_migration_batches WHERE id=${batchId} FOR UPDATE`;
    if (!batch) fail("hq-batch-not-found");
    if (batch.state === "rolled_back") return { mode: "replay", batchId };
    const entries = await tx`
      SELECT * FROM hq_migration_entries
      WHERE batch_id=${batchId} AND status='committed' AND (created_by_batch=true OR mutated_by_batch=true)
      ORDER BY created_by_batch, sequence DESC FOR UPDATE
    `;
    const effects = await tx`
      SELECT * FROM hq_migration_effects
      WHERE batch_id=${batchId} AND status='active' AND created_by_batch=true
      ORDER BY CASE effect_kind
        WHEN 'review-member' THEN 1
        WHEN 'review-item' THEN 2
        WHEN 'review-source' THEN 3
        ELSE 4
      END, id
      FOR UPDATE
    `;
    const ownedIds = new Set(
      entries
        .filter((entry) => entry.created_by_batch)
        .map((entry) => String(entry.destination_id))
        .filter(Boolean),
    );
    const restoredRows = new Map(
      entries
        .filter((e) => e.mutated_by_batch && !e.created_by_batch)
        .map((e) => [String(e.destination_id), e]),
    );
    const changed = [];
    for (const effect of effects) {
      const current = await effectSnapshot(
        tx,
        effect.effect_kind,
        effect.effect_key,
      );
      if (canonicalJson(current) !== canonicalJson(effect.after_snapshot))
        changed.push(`${effect.source_key}:${effect.effect_kind}`);
    }
    for (const entry of entries) {
      const current = await currentSnapshot(tx, entry);
      if (canonicalJson(current) !== canonicalJson(entry.after_snapshot))
        changed.push(entry.source_key);
      if (
        entry.created_by_batch &&
        (await hasExternalReferences(
          tx,
          entry,
          ownedIds,
          effects,
          restoredRows,
        ))
      )
        changed.push(`${entry.source_key}:external-reference`);
    }
    if (changed.length) return { mode: "needs-review", batchId, changed };
    for (const effect of effects) {
      const key = effect.effect_key;
      if (effect.effect_kind === "project-library")
        await tx`DELETE FROM project_library_items WHERE project_id=${key.projectId} AND item_id=${key.itemId}`;
      if (effect.effect_kind === "quest-library")
        await tx`DELETE FROM quest_library_items WHERE quest_id=${key.questId} AND item_id=${key.itemId}`;
      if (effect.effect_kind === "quest-prerequisite")
        await tx`DELETE FROM quest_prerequisites WHERE id=${key.id} AND owner_key='local'`;
      if (effect.effect_kind === "weekly-membership")
        await tx`DELETE FROM weekly_quest_memberships WHERE owner_key='local' AND week_start=${key.weekStart} AND position=${Number(key.position)}`;
      if (effect.effect_kind === "review-member")
        await tx`DELETE FROM review_collection_members WHERE owner_key='local' AND collection_id=${key.collectionId} AND item_id=${key.itemId}`;
      if (effect.effect_kind === "review-item")
        await tx`DELETE FROM movement_review_items WHERE owner_key='local' AND content_item_id=${key.contentItemId}`;
      if (effect.effect_kind === "review-source")
        await tx`DELETE FROM movement_review_sources WHERE owner_key='local' AND id=${key.id}`;
      await tx`UPDATE hq_migration_effects SET status='rolled_back', updated_at=now() WHERE id=${effect.id}`;
    }
    for (const entry of entries) {
      const table = {
        project: "projects",
        quest: "quests",
        note: "content_items",
        review: "content_items",
        "quest-group": "quest_groups",
        "project-area": "project_areas",
      }[entry.entry_kind];
      if (!table || !entry.destination_id) continue;
      if (entry.mutated_by_batch && !entry.created_by_batch)
        await restoreSnapshot(
          tx,
          table,
          entry.destination_id,
          entry.before_snapshot,
        );
      else
        await tx.unsafe(
          `DELETE FROM "${table}" WHERE id=$1 AND owner_key='local'`,
          [entry.destination_id],
        );
      await tx`UPDATE hq_migration_entries SET status='rolled_back', updated_at=now() WHERE id=${entry.id}`;
    }
    await tx`UPDATE hq_migration_batches SET state='rolled_back', rolled_back_at=now(), updated_at=now() WHERE id=${batchId}`;
    return { mode: "rolled-back", batchId, entries: entries.length };
  });
}
