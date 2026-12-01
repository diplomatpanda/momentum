import type { HarnessOption } from "./harness";
import type { AssignmentOptions } from "./runs";

export type AssignmentExecutionMode = "live" | "simulated";

type Candidate = AssignmentOptions["agents"][number];

export function draftHarness(agent: Candidate, harnesses: HarnessOption[]) {
  return agent.capabilityIds.includes("write_draft")
    ? harnesses.find(
        (harness) =>
          harness.id === agent.defaultHarnessId &&
          harness.available &&
          harness.capabilities.includes("write_draft") &&
          (!agent.crewRuntimeKeys?.length ||
            agent.crewRuntimeKeys.every((key) =>
              harness.crewRuntimeKeys?.includes(key),
            )),
      )
    : undefined;
}

export function autoAssignmentMode(
  agents: Candidate[],
  harnesses: HarnessOption[],
): AssignmentExecutionMode | null {
  const available = agents.map((agent) => draftHarness(agent, harnesses));
  if (available.some((harness) => harness && !harness.simulated)) return "live";
  return available.some((harness) => harness?.simulated) ? "simulated" : null;
}

type Profile = Candidate & {
  templateId: string;
  role: string;
  specialties: string[];
};

const termsByTemplate: Record<string, string> = {
  scout: "research investigate compare sources evidence fact-check",
  patch: "build implement code debug fix technical design",
  muse: "write draft edit revise rewrite copy story",
  sage: "synthesize summarize organise organize distill knowledge",
  pip: "triage checklist breakdown prioritize sequence",
};

function words(text: string) {
  return new Set(
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu),
  );
}

export function bestCompanion(
  candidates: Profile[],
  context: { task: string; notes: string; related: string },
  outcomeScores: ReadonlyMap<string, number> = new Map(),
) {
  const task = words(context.task);
  const notes = words(context.notes);
  const related = words(context.related);
  const ranked = candidates.map((agent) => {
    const terms = [
      ...words(
        [agent.role, ...agent.specialties, termsByTemplate[agent.templateId]]
          .filter(Boolean)
          .join(" "),
      ),
    ].filter((word) => word.length > 2 && word !== "companion");
    return {
      agent,
      task: terms.filter((term) => task.has(term)).length,
      notes: terms.filter((term) => notes.has(term)).length,
      related: terms.filter((term) => related.has(term)).length,
      outcomeScore: outcomeScores.get(agent.id) ?? 0,
    };
  });
  // Stable ties follow the candidate order from the database.
  ranked.sort(
    (a, b) =>
      b.task - a.task ||
      b.notes - a.notes ||
      b.related - a.related ||
      b.outcomeScore - a.outcomeScore,
  );
  return ranked[0]?.agent;
}
