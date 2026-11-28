import test from "node:test";
import assert from "node:assert/strict";
import {
  libraryNoteSubtype,
  libraryNoteSubtypes,
  tagsWithLibraryNoteSubtype,
} from "../lib/library-note.ts";

test("legacy Link and Review rows keep compatibility while projecting notes", () => {
  assert.deepEqual(libraryNoteSubtypes("Link", []), ["link"]);
  assert.deepEqual(libraryNoteSubtypes("Note", ["subtype:person"]), ["person"]);
  assert.deepEqual(libraryNoteSubtypes("Review", []), ["note"]);
  assert.equal(libraryNoteSubtype("Review", ["subtype:tool"]), "tool");
});

test("subtype tags support multiple memberships without dropping user tags", () => {
  assert.deepEqual(
    tagsWithLibraryNoteSubtype(
      ["project:demo", "type:old"],
      ["resource", "tool", "link"],
    ),
    [
      "project:demo",
      "type:old",
      "subtype:resource",
      "subtype:tool",
      "subtype:link",
    ],
  );
});
