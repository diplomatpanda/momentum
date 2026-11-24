import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKSPACE_PROFILE_ID,
  WORKSPACE_PROFILE_VERSION,
  getWorkspaceProfile,
  validateWorkspaceProfiles,
  validateWorkspaceRow,
  workspaceProfiles,
} from "../scripts/m20-profile-workspace.mjs";

test("workspace profile is explicit, unique, and includes the shipped canonical graph", () => {
  assert.equal(WORKSPACE_PROFILE_ID, "momentum.workspace");
  assert.equal(WORKSPACE_PROFILE_VERSION, 2);
  assert.equal(validateWorkspaceProfiles(), true);
  for (const table of [
    "content_items",
    "projects",
    "project_milestones",
    "quests",
    "project_events",
    "quest_prerequisites",
    "note_relations",
    "content_asset_blobs",
    "content_item_attachments",
    "agents",
    "agent_runs",
    "run_events",
    "run_artifacts",
    "weekly_weeks",
    "project_templates",
    "quest_templates",
  ])
    assert.ok(getWorkspaceProfile(table), `missing ${table}`);
  assert.equal(
    new Set(workspaceProfiles.map((entry) => entry.table)).size,
    workspaceProfiles.length,
  );
  assert.equal(getWorkspaceProfile("library_item_previews"), null);
  assert.equal(
    getWorkspaceProfile("agent_runs").fields.error_message,
    undefined,
  );
});

test("portable projection rejects unknown columns and operational rows", () => {
  assert.throws(
    () => validateWorkspaceRow("projects", { id: "p", secret: "no" }),
    /not portable/,
  );
  assert.throws(
    () =>
      validateWorkspaceRow("agent_runs", {
        id: "run",
        status: "running",
        owner_key: "local",
      }),
    /failed portable validation/,
  );
  assert.equal(
    validateWorkspaceRow("agent_runs", {
      id: "run",
      status: "failed",
      owner_key: "local",
      review_state: null,
      scope: {},
    }),
    true,
  );
  assert.throws(
    () =>
      validateWorkspaceRow("content_asset_blobs", {
        owner_key: "local",
        checksum_sha256: "abc",
        state: "published",
        staging_name: "temp",
      }),
    /failed portable validation/,
  );
});

test("profile field types preserve nullable and composite relationships", () => {
  const project = getWorkspaceProfile("projects");
  assert.equal(project.fields.checkpoint_at, "timestamp?");
  assert.ok(
    project.refs.some(
      (item) =>
        item.columns.length === 3 && item.table === "recurrence_occurrences",
    ),
  );
  const blob = getWorkspaceProfile("content_asset_blobs");
  assert.deepEqual(blob.key, ["owner_key", "checksum_sha256"]);
  assert.equal(blob.fields.byte_size, "bigint");
  const notes = getWorkspaceProfile("note_relations");
  assert.equal(notes.fields.target_candidate_ids, "uuidArray");
  assert.equal(
    project.refs.find((item) => item.table === "recurrence_occurrences")
      .deferInsert,
    true,
  );
  assert.equal(getWorkspaceProfile("recurrences"), null);
});

test("runs retain source scope references and artifacts require a checksum", () => {
  assert.throws(
    () =>
      validateWorkspaceRow("agent_runs", {
        id: "run",
        owner_key: "local",
        status: "failed",
        scope: { sourceRefs: [{ id: "x", version: 1, checksum: "bad" }] },
      }),
    /failed portable validation/,
  );
  assert.throws(
    () =>
      validateWorkspaceRow("run_artifacts", {
        id: "a",
        run_id: "r",
        body: "draft",
        checksum: "bad",
      }),
    /failed portable validation/,
  );
  assert.equal(
    validateWorkspaceRow("run_artifacts", {
      id: "a",
      run_id: "r",
      body: "draft",
      checksum: createHash("sha256").update("draft").digest("hex"),
    }),
    true,
  );
});
