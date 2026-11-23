export const SUPPORTED_RUN_KINDS = ["quest", "library_enrichment"] as const;
export type SupportedRunKind = (typeof SUPPORTED_RUN_KINDS)[number];
export const SUPPORTED_RUN_KIND_SQL = "('quest','library_enrichment')";

export function isSupportedRunKind(value: unknown): value is SupportedRunKind {
  return value === "quest" || value === "library_enrichment";
}
