import { createHash } from "node:crypto";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";
import { normalizeReviewStage } from "./review-properties";

export { canonicalJson };

export const GENERATED_FILTER_MAX_LIMIT = 100;
export type GeneratedPropertyFilter = {
  version: 1;
  kind: "property-filter";
  clauses: [{ property: "stage"; operator: "equals"; value: string }];
  sort: [
    { property: "priority"; direction: "asc" | "desc" },
    { property: "id"; direction: "asc" },
  ];
  limit: number;
};

export class GeneratedFilterValidationError extends Error {
  override name = "GeneratedFilterValidationError";
}

function object(value: unknown, fields: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new GeneratedFilterValidationError("The generated rule is invalid.");
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(row, key))
  )
    throw new GeneratedFilterValidationError(
      "The generated rule has unsupported or missing fields.",
    );
  return row;
}

export function normalizeGeneratedFilter(
  input: unknown,
): GeneratedPropertyFilter {
  const rule = object(input, ["version", "kind", "clauses", "sort", "limit"]);
  if (
    rule.version !== 1 ||
    rule.kind !== "property-filter" ||
    !Array.isArray(rule.clauses) ||
    rule.clauses.length !== 1 ||
    !Array.isArray(rule.sort) ||
    rule.sort.length < 1 ||
    rule.sort.length > 2 ||
    typeof rule.limit !== "number" ||
    !Number.isInteger(rule.limit) ||
    rule.limit < 1 ||
    rule.limit > GENERATED_FILTER_MAX_LIMIT
  )
    throw new GeneratedFilterValidationError(
      "Choose one Stage, a Priority sort, and a limit from 1 to 100.",
    );
  const stage = object(rule.clauses[0], ["property", "operator", "value"]);
  if (stage.property !== "stage" || stage.operator !== "equals")
    throw new GeneratedFilterValidationError("The rule must match a Stage.");
  let value: string | null;
  try {
    value = normalizeReviewStage(stage.value);
  } catch (error) {
    throw new GeneratedFilterValidationError(
      error instanceof Error ? error.message : "Choose a valid Stage.",
    );
  }
  if (!value) throw new GeneratedFilterValidationError("Choose a Stage.");
  const sort = object(rule.sort[0], ["property", "direction"]);
  if (
    sort.property !== "priority" ||
    (sort.direction !== "asc" && sort.direction !== "desc")
  )
    throw new GeneratedFilterValidationError("Sort by Priority.");
  if (rule.sort.length === 2) {
    const tie = object(rule.sort[1], ["property", "direction"]);
    if (tie.property !== "id" || tie.direction !== "asc")
      throw new GeneratedFilterValidationError(
        "The rule has an invalid tie order.",
      );
  }
  return {
    version: 1,
    kind: "property-filter",
    clauses: [{ property: "stage", operator: "equals", value }],
    sort: [
      { property: "priority", direction: sort.direction },
      { property: "id", direction: "asc" },
    ],
    limit: rule.limit,
  };
}

export function generatedFilterFingerprint(input: unknown) {
  return createHash("sha256")
    .update(
      "momentum:m23-generated-filter:v1\0" +
        canonicalJson(normalizeGeneratedFilter(input)),
    )
    .digest("hex");
}
