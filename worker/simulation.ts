import { createHash } from "node:crypto";
import type { RunScope } from "./types";

export function simulatedArtifact(scope: RunScope) {
  const lines = [
    "# Simulated Momentum draft",
    "",
    "> Demo output only. No external agent or connector was called.",
    "",
    `## ${scope.questTitle || "Untitled quest"}`,
    "",
    scope.goal || "No goal supplied.",
  ];

  if (scope.questNotes) lines.push("", `Notes: ${scope.questNotes}`);
  if (scope.items.length) {
    lines.push("", "## Library context");
    for (const item of scope.items) lines.push(`- ${item.title}: ${item.body}`);
  }
  if (scope.revisionNote)
    lines.push("", `Revision note: ${scope.revisionNote}`);

  const body = `${lines.join("\n")}\n`;
  return { body, checksum: createHash("sha256").update(body).digest("hex") };
}
