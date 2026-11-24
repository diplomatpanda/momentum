import { digestRecovery, isRecoveryHash } from "./m20-selection-contract.mjs";
import { canonicalJson } from "./m20-canonical-json.mjs";

function fields(definition) {
  return Object.fromEntries(
    definition
      .trim()
      .split(/\s+/)
      .map((field) => field.split(":")),
  );
}
const ref = (table, column, target = "id", deferInsert = false) => ({
  table,
  columns: [column],
  target: [target],
  deferInsert,
});
const child = (table, column, source = "id") => ({
  table,
  columns: [column],
  source: [source],
});
const stamps = "created_at:timestamp updated_at:timestamp";
const owner = "owner_key:owner";
const id = "id:uuid";
const request = "request_id:uuid";
const version = "version:int";
const item = "item_id:uuid";
const scopeSourceKinds = {
  library: "content_items",
  project_checkpoint: "projects",
  quest: "quests",
  run: "agent_runs",
};

function byId(table, id) {
  return { table, columns: ["id"], values: [id] };
}

function scopeReferences(scope) {
  const refs = [];
  for (const item of scope.guideSources ?? []) {
    const table = scopeSourceKinds[item.kind];
    if (!table) throw new Error("unsupported Movement recovery source");
    refs.push(byId(table, item.id));
  }
  for (const item of scope.items ?? [])
    refs.push(byId("content_items", item.id));
  const target = scope.movement?.target;
  if (target?.kind === "existing_project")
    refs.push(byId("projects", target.projectId));
  return refs;
}

function assertPreviewUrl(value) {
  if (value === null) return;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("preview recovery URL is invalid");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("preview recovery URL contains unsupported metadata");
}

function resultReferences(result) {
  return (result.items ?? []).map((entry) => {
    switch (entry.kind) {
      case "project":
        return byId("projects", entry.targetId);
      case "quest":
        return byId("quests", entry.targetId);
      case "prerequisite":
        return byId("quest_prerequisites", entry.targetId);
      default:
        throw new Error("unsupported Coordinator recovery result");
    }
  });
}

function templateReference(row) {
  if (!["project", "quest"].includes(row.template_kind))
    throw new Error("unsupported recurrence template kind");
  return byId(
    row.template_kind === "project" ? "project_templates" : "quest_templates",
    row.template_id,
  );
}

function requireChecksum(value) {
  if (!isRecoveryHash(value)) throw new Error("invalid history checksum");
}

function ledgerDestination(row) {
  if (!row.destination_id) return [];
  const table = {
    project: "projects",
    quest: "quests",
    note: "content_items",
    "note-relation": "note_relations",
    "content-item-attachment": "content_item_attachments",
  }[row.destination_kind];
  if (!table) throw new Error("unsupported recovery ledger destination");
  return [byId(table, row.destination_id)];
}

export const historyProfiles = [
  {
    table: "template_apply_receipts",
    key: ["owner_key", "request_id"],
    fields: fields(
      owner +
        " " +
        request +
        " mode:text project_template_id:uuid? quest_template_id:uuid? template_version:int payload_hash:text normalized_payload:json target_project_id:uuid? target_project_version:int? project_id:uuid? quest_ids:uuidArray created_at:timestamp",
    ),
    refs: [
      ref("project_templates", "project_template_id"),
      ref("quest_templates", "quest_template_id"),
      ref("projects", "target_project_id"),
      ref("projects", "project_id"),
    ],
    references: (row) =>
      row.quest_ids.map((questId) => byId("quests", questId)),
    validate(row) {
      requireChecksum(row.payload_hash);
    },
  },
  {
    table: "import_batches",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " schema_version:int source_kind:text fixture_revision:text source_fingerprint:text manifest_checksum:text mapping_fingerprint:text permission_snapshot:json permission_snapshot_checksum:text state:text expected_counts:json actual_counts:json apply_receipt_checksum:text? rollback_receipt_checksum:text? created_at:timestamp applied_at:timestamp? reconciled_at:timestamp? rolled_back_at:timestamp? updated_at:timestamp",
    ),
    children: [
      child("import_ledger_entries", "batch_id"),
      child("import_operation_receipts", "batch_id"),
    ],
    validate(row) {
      if (
        row.state !== "applied" ||
        !row.applied_at ||
        row.rollback_receipt_checksum
      )
        throw new Error("only applied import evidence is portable");
      requireChecksum(row.apply_receipt_checksum);
      for (const hash of [
        row.source_fingerprint,
        row.manifest_checksum,
        row.mapping_fingerprint,
        row.permission_snapshot_checksum,
      ])
        requireChecksum(hash);
    },
  },
  {
    table: "import_ledger_entries",
    key: ["id"],
    fields: fields(
      id +
        " batch_id:uuid sequence:int source_key:text entry_kind:text source_path:text source_checksum:text occurrence_locator:text? destination_kind:text? destination_id:uuid? canonical_relation_id:uuid? planned_fingerprint:text observed_version:int? decision:text status:text candidate_destinations:json provenance:json before_snapshot:json? after_snapshot:json? reason_code:text? reason_evidence:json retry_class:text? operation_receipt_checksum:text? blob_checksum_sha256:text? " +
        stamps,
    ),
    refs: [
      ref("import_batches", "batch_id"),
      ref("note_relations", "canonical_relation_id"),
    ],
    references: ledgerDestination,
    validate(row) {
      const path = row.source_path;
      if (
        /^[A-Za-z]:|\\/.test(path) ||
        path.split("/").some((part) => !part || part === "." || part === "..")
      )
        throw new Error("import recovery source path is unsafe");
      requireChecksum(row.source_checksum);
      if (!["committed", "unchanged", "unresolved"].includes(row.status))
        throw new Error("import recovery includes unfinished ledger state");
    },
  },
  {
    table: "import_operation_receipts",
    key: ["id"],
    fields: fields(
      id +
        " batch_id:uuid sequence:int entry_id:uuid operation:text " +
        request +
        " before_fingerprint:text? after_fingerprint:text? result:text reason_code:text? receipt_checksum:text created_at:timestamp",
    ),
    refs: [
      ref("import_batches", "batch_id"),
      {
        table: "import_ledger_entries",
        columns: ["batch_id", "entry_id", "sequence"],
        target: ["batch_id", "id", "sequence"],
      },
    ],
    validate(row) {
      requireChecksum(row.receipt_checksum);
    },
  },
  {
    table: "library_item_previews",
    key: ["item_id"],
    fields: fields(
      item +
        " " +
        request +
        " source_url:text final_url:text? title:text? excerpt:text? status:text content_sha256:text? fetched_at:timestamp? error_code:text? " +
        stamps,
    ),
    refs: [ref("content_items", "item_id")],
    validate(row) {
      if (!["ready", "failed"].includes(row.status))
        throw new Error("pending preview work is not portable");
      assertPreviewUrl(row.source_url);
      assertPreviewUrl(row.final_url);
      if (row.content_sha256 !== null) requireChecksum(row.content_sha256);
    },
  },
  {
    table: "library_discover_decisions",
    key: ["item_id"],
    fields: fields(item + " decision:text skipped_until:timestamp? " + stamps),
    refs: [ref("content_items", "item_id")],
  },
  {
    table: "discover_relevance_decisions",
    key: ["owner_key", "signal_id"],
    fields: fields(
      owner +
        " signal_id:text " +
        request +
        " source_item_id:uuid source_item_version:int decision:text evidence_fingerprint:text cooldown_until:timestamp? " +
        stamps,
    ),
    refs: [ref("content_items", "source_item_id")],
  },
  {
    table: "library_suggestions",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " content_item_id:uuid run_id:uuid item_version:int status:text body:text? suggestion_json:json? " +
        version +
        " project_candidates:json model:text? generated_at:timestamp? " +
        stamps,
    ),
    refs: [
      ref("content_items", "content_item_id"),
      ref("agent_runs", "run_id"),
    ],
    references: (row) =>
      row.project_candidates.map((entry) =>
        byId("projects", entry.id ?? entry.projectId),
      ),
  },
  {
    table: "assistant_requests",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " " +
        request +
        " kind:text question:text scope:json fingerprint:text destination:text " +
        stamps,
    ),
    children: [child("agent_runs", "assistant_request_id")],
    references: (row) => scopeReferences(row.scope),
    validate(row) {
      requireChecksum(row.fingerprint);
    },
  },
  {
    table: "coordinator_apply_receipts",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " " +
        request +
        " run_id:uuid run_kind:text proposal_version:int immutable_artifact_checksum:text selection_fingerprint:text selected_item_ids:json result:text created_at:timestamp",
    ),
    refs: [ref("agent_runs", "run_id")],
  },
  {
    table: "coordinator_apply_results",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " " +
        request +
        " run_id:uuid run_kind:text accepted_run_version:int proposal_version:int immutable_artifact_checksum:text selection_fingerprint:text approval_fingerprint:text selected_item_ids:json expected_items:json result:json result_checksum:text created_at:timestamp",
    ),
    refs: [ref("agent_runs", "run_id")],
    references: (row) => resultReferences(row.result),
    validate(row) {
      if (digestRecovery(canonicalJson(row.result)) !== row.result_checksum)
        throw new Error("Coordinator result checksum mismatch");
    },
  },
  {
    table: "recurrences",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " " +
        request +
        " mode:text template_id:uuid template_kind:text template_version:int target_project_id:uuid? target_project_version:int? timezone:text start_date:date end_date:date? frequency:text interval:int weekdays:textArray month_day:text? due_offset_days:int state:text " +
        version +
        " " +
        stamps,
    ),
    refs: [ref("projects", "target_project_id")],
    children: [
      child("recurrence_occurrences", "recurrence_id"),
      child("recurrence_events", "recurrence_id"),
    ],
    references: (row) => [templateReference(row)],
  },
  {
    table: "recurrence_occurrences",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " recurrence_id:uuid occurrence_key:text original_scheduled_on:date effective_scheduled_on:date effective_due_on:date state:text " +
        version +
        " instance_project_id:uuid? instance_quest_id:uuid? generated_project_request_id:uuid? generated_quest_request_id:uuid? " +
        stamps,
    ),
    refs: [
      ref("recurrences", "recurrence_id"),
      ref("projects", "instance_project_id"),
      ref("quests", "instance_quest_id"),
    ],
  },
  {
    table: "recurrence_events",
    key: ["id"],
    fields: fields(
      id +
        " " +
        owner +
        " recurrence_id:uuid occurrence_id:uuid? " +
        request +
        " event_type:text recurrence_version:int occurrence_version:int? instance_version:int? original_scheduled_on:date? previous_effective_scheduled_on:date? effective_scheduled_on:date? previous_effective_due_on:date? effective_due_on:date? template_id:uuid template_kind:text template_version:int payload_hash:text details:json created_at:timestamp",
    ),
    refs: [
      ref("recurrences", "recurrence_id"),
      ref("recurrence_occurrences", "occurrence_id"),
      {
        table: "recurrence_receipts",
        columns: ["owner_key", "request_id"],
        target: ["owner_key", "request_id"],
      },
    ],
    references: (row) => [templateReference(row)],
  },
  {
    table: "recurrence_receipts",
    key: ["owner_key", "request_id"],
    fields: fields(
      owner +
        " " +
        request +
        " command:text payload_hash:text normalized_payload:json result_json:json created_at:timestamp",
    ),
    validate(row) {
      requireChecksum(row.payload_hash);
    },
  },
];
