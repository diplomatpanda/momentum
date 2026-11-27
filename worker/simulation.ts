import { createHash } from "node:crypto";
import type { RunScope } from "./types";

export function simulatedArtifact(scope: RunScope) {
  if (scope.kind === "assistant_guide") {
    const sources = scope.guideSources ?? [];
    const lines = [
      "# Movement guide",
      "",
      "> MockAdapter result. No live provider or external action was used.",
      "",
      `## ${scope.goal || "Workspace question"}`,
      "",
    ];
    if (!sources.length) {
      lines.push(
        "No selected evidence supports an answer yet. Select a project checkpoint or Library fact and try again.",
      );
    } else {
      lines.push("Based only on the selected Momentum records:", "");
      for (const [index, source] of sources.entries())
        lines.push(
          `${source.body}`,
          `\n[Source ${index + 1}: ${source.title} · v${source.version}]`,
          "",
        );
    }
    if (scope.peopleContext) {
      lines.push(
        "## Selected People context",
        "",
        `Person: ${scope.peopleContext.person.displayName}${scope.peopleContext.person.organization ? ` · ${scope.peopleContext.person.organization}` : ""}`,
        "",
      );
      for (const summary of [
        ...scope.peopleContext.interactions,
        ...scope.peopleContext.followUps,
      ]) {
        lines.push(summary.body, `[People summary · v${summary.version}]`, "");
      }
    }
    const body = `${lines.join("\n").trimEnd()}\n`;
    return { body, checksum: createHash("sha256").update(body).digest("hex") };
  }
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
    for (const [index, item] of scope.items.entries())
      lines.push(
        scope.kind === "library_enrichment"
          ? `- ${item.title}: ${item.body}`
          : `- [source ${index + 1}] ${item.title}: ${item.body}`,
      );
  }
  if (scope.revisionNote)
    lines.push("", `Revision note: ${scope.revisionNote}`);
  if (scope.priorArtifact)
    lines.push("", "## Previous draft", "", scope.priorArtifact.body);

  const body = `${lines.join("\n")}\n`;
  return { body, checksum: createHash("sha256").update(body).digest("hex") };
}
