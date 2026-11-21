import { normalizeTags } from "./tags";

export const SUGGESTION_BODY_LIMIT = 12_000;
export const SUGGESTION_NOTE_LIMIT = 2_500;

export type EnrichmentSuggestion = {
  summary: string;
  tags: { label: string; reason: string }[];
  projects: { projectId: string; reason: string }[];
};

type Candidate = { id: string; name: string; state: string };

export function parseEnrichmentSuggestion(
  body: string,
  candidates: readonly Candidate[],
): EnrichmentSuggestion | null {
  let value: unknown;
  try {
    const fenced = body.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    value = JSON.parse(fenced?.[1] ?? body);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 3 ||
    typeof record.summary !== "string" ||
    !record.summary.trim() ||
    record.summary.trim().length > 1200
  )
    return null;
  if (
    !Array.isArray(record.tags) ||
    !Array.isArray(record.projects) ||
    record.tags.length > 3 ||
    record.projects.length > 5
  )
    return null;
  const candidateIds = new Set(
    candidates
      .filter((candidate) => candidate.state === "active")
      .map((candidate) => candidate.id),
  );
  const tags: EnrichmentSuggestion["tags"] = [];
  for (const raw of record.tags) {
    if (!raw || typeof raw !== "object" || Object.keys(raw).length !== 2)
      return null;
    const item = raw as Record<string, unknown>;
    if (
      typeof item.label !== "string" ||
      typeof item.reason !== "string" ||
      !item.reason.trim() ||
      item.reason.length > 500
    )
      return null;
    let labels: string[];
    try {
      labels = normalizeTags([item.label]);
    } catch {
      return null;
    }
    if (labels.length !== 1) return null;
    tags.push({ label: labels[0], reason: item.reason.trim() });
  }
  if (new Set(tags.map((tag) => tag.label)).size !== tags.length) return null;
  const projects: EnrichmentSuggestion["projects"] = [];
  for (const raw of record.projects) {
    if (!raw || typeof raw !== "object" || Object.keys(raw).length !== 2)
      return null;
    const item = raw as Record<string, unknown>;
    if (
      typeof item.projectId !== "string" ||
      typeof item.reason !== "string" ||
      !item.reason.trim() ||
      item.reason.length > 500 ||
      !candidateIds.has(item.projectId)
    )
      return null;
    projects.push({ projectId: item.projectId, reason: item.reason.trim() });
  }
  if (
    new Set(projects.map((project) => project.projectId)).size !==
    projects.length
  )
    return null;
  return { summary: record.summary.trim(), tags, projects };
}
