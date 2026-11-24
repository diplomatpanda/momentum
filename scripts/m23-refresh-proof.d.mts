export function generatedReceiptHash(request: unknown): string;
export function generatedProofHash(proof: unknown): string;
export function assertGeneratedRefreshProof(
  row: Record<string, unknown>,
  receipt: Record<string, unknown>,
  collection?: { id: string; version: number },
): void;
