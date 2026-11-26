import assert from "node:assert/strict";
import test from "node:test";
import {
  readableLibraryExcerpt,
  stripInitialFrontmatter,
} from "../lib/library-text.ts";

test("readable excerpts omit initial frontmatter without changing canonical text", () => {
  const canonical = `---\ntitle: Imported note\ntags:\n  - vault\n---\n\n# The actual note\n\nKeep this source intact.`;

  assert.equal(
    stripInitialFrontmatter(canonical),
    "# The actual note\n\nKeep this source intact.",
  );
  assert.equal(
    readableLibraryExcerpt(canonical),
    "# The actual note\n\nKeep this source intact.",
  );
  assert.equal(canonical.startsWith("---\n"), true);
});

test("ordinary text and incomplete frontmatter remain readable as authored", () => {
  assert.equal(
    stripInitialFrontmatter("A plain saved note"),
    "A plain saved note",
  );
  const incomplete = "---\ntitle: Still authored text\nNo closing fence";
  assert.equal(stripInitialFrontmatter(incomplete), incomplete);
  const separated =
    "---\nA paragraph between horizontal rules.\n---\nNext paragraph";
  assert.equal(stripInitialFrontmatter(separated), separated);
});
