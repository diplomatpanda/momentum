export const MAX_REVIEW_STAGE_LENGTH = 80;
export const MAX_REVIEW_PRIORITY = 999;

export function normalizeReviewStage(value: unknown) {
  if (value === null) return null;
  if (typeof value !== "string")
    throw new Error("Stage must be text or empty.");
  const stage = value.trim().toLowerCase();
  if (stage.length > MAX_REVIEW_STAGE_LENGTH || /\p{Cc}/u.test(stage))
    throw new Error(
      "Stage must be 80 characters or fewer without control characters.",
    );
  return stage || null;
}

export function normalizeReviewPriority(value: unknown) {
  if (value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_REVIEW_PRIORITY
  )
    throw new Error("Priority must be a whole number from 1 to 999 or empty.");
  return value;
}
