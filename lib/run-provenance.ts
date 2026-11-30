import { createHash } from "node:crypto";
import type { RunReviewState, ScopeItem } from "./runs";

export type CitationSource = {
  index: number;
  id: string;
  version: number;
  title: string;
  body: string;
  checksum: string;
  currentVersion?: number | null;
  currentStatus?: "current" | "changed" | "archived" | "missing";
};

export type Citation = {
  marker: string;
  /** UTF-16 offset into the immutable artifact body. */
  offset: number;
  sourceIndex: number;
  sourceId: string;
  sourceVersion: number;
  sourceChecksum: string;
  /** This records an authorized reference, not a verified factual claim. */
  status: "authorized_reference";
  claimVerified: false;
};

export type RunProvenance = {
  sources: CitationSource[];
  citations: Citation[];
  unknownMarkers: string[];
};

export type ComparisonDecision = {
  state: RunReviewState;
  feedback: string | null;
  createdAt: string;
};

export type RunComparison = {
  previous: {
    run: {
      id: string;
      previousRunId: string | null;
      companionName: string;
      harnessId: string;
      harnessName: string;
      model: string | null;
      harnessVersion: string | null;
      createdAt: string;
      finishedAt: string | null;
    };
    artifact: { body: string; checksum: string; createdAt: string };
    provenance: RunProvenance;
    decision: ComparisonDecision;
  };
  feedback: string;
  requestedAt: string;
  currentDecision: ComparisonDecision | null;
};

function checksum(body: string) {
  return createHash("sha256").update(body).digest("hex");
}

function source(item: ScopeItem, index: number): CitationSource {
  return {
    index,
    id: item.id,
    version: item.version,
    title: item.title,
    body: item.body,
    checksum: checksum(item.body),
  };
}

function isScopeItem(value: unknown): value is ScopeItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ScopeItem>;
  return (
    typeof item.id === "string" &&
    typeof item.version === "number" &&
    Number.isInteger(item.version) &&
    item.version >= 1 &&
    typeof item.title === "string" &&
    typeof item.body === "string"
  );
}

/**
 * Derive provenance from the immutable run scope and artifact at read time.
 * The source list is deliberately independent from citations so unused supplied
 * sources remain visible to reviewers.
 */
export function deriveRunProvenance(
  artifactBody: string,
  scope: { items?: unknown } | null | undefined,
): RunProvenance {
  const items = Array.isArray(scope?.items) ? scope.items : [];
  const sources = items.flatMap((item, offset) =>
    isScopeItem(item) ? [source(item, offset + 1)] : [],
  );
  const byIndex = new Map(sources.map((item) => [item.index, item]));
  const citations: Citation[] = [];
  const unknownMarkers: string[] = [];
  const markerPattern = /\[source[ \t]+([^\][\r\n]+)\]/gi;

  for (const match of artifactBody.matchAll(markerPattern)) {
    const raw = match[0];
    const token = match[1].trim();
    const index = /^[1-9]\d*$/.test(token) ? Number(token) : Number.NaN;
    const cited = Number.isSafeInteger(index) && byIndex.get(index);
    if (!cited) {
      const label = raw.length > 128 ? `${raw.slice(0, 125)}…` : raw;
      if (!unknownMarkers.includes(label) && unknownMarkers.length < 32)
        unknownMarkers.push(label);
      continue;
    }
    citations.push({
      marker: raw,
      offset: match.index ?? 0,
      sourceIndex: cited.index,
      sourceId: cited.id,
      sourceVersion: cited.version,
      sourceChecksum: cited.checksum,
      status: "authorized_reference",
      claimVerified: false,
    });
  }

  return { sources, citations, unknownMarkers };
}
