import { OPENCODE_GO_MODEL, type GeneralistDescriptor } from "./harness";

export const GENERALIST_AGENT_ID = "c624e67d-92b4-4c11-b0c5-8f4a581847d5";
export const GENERALIST_NATIVE_ID = "generalist";
export const GENERALIST_LIBRARY_EXCERPT_LENGTH = 4_000;

export function readGeneralistDescriptor(
  value: unknown,
): GeneralistDescriptor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { id, model, version, fingerprint } = value as Record<string, unknown>;
  if (
    id !== GENERALIST_NATIVE_ID ||
    model !== OPENCODE_GO_MODEL ||
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    typeof fingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(fingerprint)
  )
    return null;
  return { id, model, version, fingerprint };
}
