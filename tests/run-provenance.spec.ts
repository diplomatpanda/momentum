import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { deriveRunProvenance } from "../lib/run-provenance";
import { simulatedArtifact } from "../worker/simulation";

const item = (id: string, title: string, body: string, version = 1) => ({
  id,
  title,
  body,
  version,
});

test("derives citations from exact historical scope and keeps every supplied source", () => {
  const first = item("source-1", "One", "  exact text\n");
  const second = item("source-2", "Two", "unused source");
  const result = deriveRunProvenance(
    "Use [source 1]. The model also wrote [source 9] and [source nope].",
    { items: [first, second] },
  );

  expect(result.sources).toHaveLength(2);
  expect(result.sources[0]).toMatchObject({
    id: first.id,
    version: 1,
    title: first.title,
    body: first.body,
    checksum: createHash("sha256").update(first.body).digest("hex"),
  });
  expect(result.sources[1]).toMatchObject({
    id: second.id,
    body: second.body,
  });
  expect(result.citations).toMatchObject([
    {
      marker: "[source 1]",
      offset: 4,
      sourceId: first.id,
      sourceVersion: 1,
      status: "authorized_reference",
      claimVerified: false,
    },
  ]);
  expect(result.unknownMarkers).toEqual(["[source 9]", "[source nope]"]);
});

test("mock quest drafts use source markers while enrichment output stays separate", () => {
  const scope = {
    kind: "quest" as const,
    goal: "Draft",
    questTitle: "Quest",
    questNotes: null,
    items: [item("source-1", "One", "evidence")],
    capabilityIds: ["write_draft"],
  };
  const artifact = simulatedArtifact(scope);
  expect(artifact.body).toContain("[source 1]");
  expect(deriveRunProvenance(artifact.body, scope).citations).toHaveLength(1);

  const enrichment = simulatedArtifact({
    ...scope,
    kind: "library_enrichment",
  });
  expect(enrichment.body).not.toContain("[source 1]");
});

test("bounds malformed citation labels and preserves source positions", () => {
  const result = deriveRunProvenance(
    `[source ${"x".repeat(10000)}] [source 2]`,
    {
      items: [
        item("legacy-invalid", "Legacy", "kept in position 1"),
        item("source-2", "Two", "exact source", 4),
      ],
    },
  );
  expect(result.unknownMarkers[0].length).toBeLessThanOrEqual(128);
  expect(result.citations[0]).toMatchObject({
    sourceIndex: 2,
    sourceId: "source-2",
  });
});
