export function generatedReceiptHash(request: unknown): string;
export function generatedProofHash(proof: unknown): string;
export function assertGeneratedRefreshProof(
  row: Record<string, unknown>,
  receipt: Record<string, unknown>,
  collection?: { id: string; version: number },
): void;
export type GeneratedSourceEvidence = {
  version: 1;
  status: "resolved" | "unresolved";
  queryText: string;
  queryChecksum: string;
  sourceItemId: string | null;
  sourceItemVersion: number | null;
  sourceItemChecksum: string | null;
  unmappedProperties: Array<{ name: string; operator: string; value: string }>;
};
export const GENERATED_QUERY_MAX_BYTES: number;
export function assertGeneratedSourceEvidence(
  value: unknown,
): asserts value is GeneratedSourceEvidence;
