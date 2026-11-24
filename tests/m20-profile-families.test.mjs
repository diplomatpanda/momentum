import assert from "node:assert/strict";
import { test } from "node:test";

import {
  familyProfileTables,
  familyProfiles,
  getFamilyProfile,
  validateFamilyProfiles,
} from "../scripts/m20-profile-families.mjs";

test("M20 family profile declares the complete people and collection history graph", () => {
  validateFamilyProfiles();
  assert.deepEqual(familyProfileTables(), [
    "people",
    "person_aliases",
    "person_field_sources",
    "person_versions",
    "person_merge_candidates",
    "person_identity_decisions",
    "person_interactions",
    "person_interaction_versions",
    "person_interaction_sources",
    "person_relationships",
    "person_relationship_removals",
    "review_collections",
    "review_collection_members",
    "review_collection_action_receipts",
  ]);
  assert.deepEqual(getFamilyProfile("review_collection_action_receipts").key, [
    "owner_key",
    "request_id",
  ]);
  assert.equal(getFamilyProfile("person_interactions").children.length, 2);
  assert.deepEqual(
    getFamilyProfile("people").children.map(({ table, columns }) => [
      table,
      columns[0],
    ]),
    [
      ["person_aliases", "person_id"],
      ["person_field_sources", "person_id"],
      ["person_versions", "person_id"],
      ["person_interactions", "person_id"],
      ["person_relationships", "person_id"],
      ["person_merge_candidates", "left_person_id"],
      ["person_merge_candidates", "right_person_id"],
    ],
  );
});

test("family profile references are explicit and reject unsafe or incomplete shapes", () => {
  const people = getFamilyProfile("people");
  assert.equal(people.fields.notes, "text");
  assert.equal(
    getFamilyProfile("person_relationships").refs.find(
      (ref) => ref.table === "projects",
    ).columns[0],
    "project_id",
  );
  assert.throws(
    () =>
      validateFamilyProfiles([
        {
          table: "people;drop_table",
          key: ["id"],
          fields: { id: "uuid" },
        },
      ]),
    /table is invalid/,
  );
  assert.throws(
    () =>
      validateFamilyProfiles([
        {
          table: "unsafe",
          key: ["id"],
          fields: { id: "uuid", payload: "arbitrary_sql" },
        },
      ]),
    /invalid field declaration/,
  );
});

test("memory records remain canonical content items reached through a person relationship", () => {
  const relationship = getFamilyProfile("person_relationships");
  const memoryRef = relationship.refs.find(
    (ref) => ref.columns[0] === "library_item_id",
  );
  assert.deepEqual(memoryRef, {
    columns: ["library_item_id"],
    table: "content_items",
    target: ["id"],
  });
  assert.equal(
    familyProfiles.some((entry) => entry.table === "memories"),
    false,
  );
});
