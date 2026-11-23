/** Return whether a stored decision still applies to the current evidence. */
export function shouldHideRelevanceSuggestion(input: {
  decision: string;
  cooldownUntil: string | null;
  storedFingerprint: string;
  currentFingerprint: string;
  asOf: string;
}) {
  if (input.storedFingerprint !== input.currentFingerprint) return false;
  if (input.decision === "kept") return true;
  const cooldown = input.cooldownUntil
    ? Date.parse(input.cooldownUntil)
    : Number.NaN;
  return Number.isFinite(cooldown) && cooldown > Date.parse(input.asOf);
}
