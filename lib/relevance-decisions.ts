/** Return whether a stored decision still applies to the current evidence. */
export function shouldHideRelevanceSuggestion(input: {
  decision: string;
  cooldownUntil: string | null;
  storedFingerprint: string;
  currentFingerprint: string;
  storedItemId?: string;
  currentItemId?: string;
  storedItemVersion?: number;
  currentItemVersion?: number;
  asOf: string;
}) {
  const sameItemVersion =
    input.storedItemId !== undefined &&
    input.currentItemId !== undefined &&
    input.storedItemVersion !== undefined &&
    input.currentItemVersion !== undefined &&
    input.storedItemId === input.currentItemId &&
    input.storedItemVersion === input.currentItemVersion;
  if (input.storedFingerprint !== input.currentFingerprint && !sameItemVersion)
    return false;
  if (input.decision === "kept") return true;
  const cooldown = input.cooldownUntil
    ? Date.parse(input.cooldownUntil)
    : Number.NaN;
  return Number.isFinite(cooldown) && cooldown > Date.parse(input.asOf);
}
