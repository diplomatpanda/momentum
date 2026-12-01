import { matchingSpecialties } from "../../../lib/companion-specialty";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Avatar } from "../../../components/art";
import { CrewSimulationAssignment } from "../../../components/simulation-run";
import { SimulationHistory } from "../../../components/simulation-history";
import { CompanionHarnessSetting } from "../../../components/companion-harness-setting";
import { CrewProfileEditor } from "../../../components/crew-profile-editor";
import { CrewGrantControls } from "../../../components/crew-grant-controls";
import { WorkflowPromptCatalog } from "../../../components/workflow-prompt-catalog";
import { CrewAssetCatalog } from "../../../components/crew-asset-catalog";
import { getAgent, getCompanionHarnessChoices } from "../../../lib/db/crew";
import { listCrewAssets } from "../../../lib/db/crew-assets";
import { getWorkflowPromptCatalog } from "../../../lib/db/prompts";
import { getAssignmentQuests, getCompanionRuns } from "../../../lib/db/runs";
import { isItemId } from "../../../lib/db/http";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Companion" };

export default async function CrewProfilePage({
  params,
  searchParams,
}: {
  searchParams: Promise<{ outcome?: string }>;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { outcome } = await searchParams;
  if (!isItemId(id)) notFound();
  let agent;
  let runs;
  let quests;
  let harnessChoices;
  let promptCatalog;
  let assets;
  try {
    [agent, runs, quests, harnessChoices, promptCatalog, assets] =
      await Promise.all([
        getAgent(id),
        getCompanionRuns(id),
        getAssignmentQuests(),
        getCompanionHarnessChoices(),
        getWorkflowPromptCatalog(id),
        listCrewAssets(),
      ]);
  } catch {
    return (
      <section className="library-detail">
        <h1>Crew unavailable</h1>
        <p>Reload when the local workspace database is ready.</p>
        <Link href="/crew">Back to Crew</Link>
      </section>
    );
  }
  if (!agent) notFound();
  const specialties = agent.specialties;
  const ranked = quests
    .map((q) => ({ ...q, fit: matchingSpecialties(q.title, specialties) }))
    .sort((a, b) => b.fit.length - a.fit.length);
  const accepted = runs.find((run) => run.reviewState === "accepted");
  const filtered = runs.filter((run) =>
    outcome === "accepted"
      ? run.reviewState === "accepted"
      : outcome === "revised"
        ? run.reviewState === "changes_requested"
        : outcome === "failed"
          ? run.status === "failed"
          : true,
  );
  return (
    <section className="library-detail crew-profile">
      <Link className="back-link" href="/crew">
        ← Back to Crew
      </Link>
      <div className="crew-profile-hero">
        <Avatar agent={agent.templateId} size="lg" />
        <div>
          <span className="eyebrow">Companion profile</span>
          <h1>{agent.name}</h1>
          <p className="screen-description">{agent.role}</p>
        </div>
      </div>
      <div className="record-meta crew-profile-meta">
        <span className="status-pill status-purple">
          {agent.simulationAvailable
            ? "Simulation available"
            : "Simulation unavailable"}
        </span>
        <span className="status-pill status-green">
          {agent.enabled ? "Enabled" : "Not recruited"}
        </span>
      </div>
      <div className="simulation-actions">
        {agent.simulationAvailable && (
          <CrewSimulationAssignment agentId={agent.id} quests={ranked} />
        )}
      </div>
      <section
        className="panel crew-profile-status"
        aria-labelledby="companion-next-action"
      >
        <div className="section-title">
          <div>
            <span className="eyebrow">Readiness</span>
            <h2 id="companion-next-action">
              {agent.enabled && agent.simulationAvailable
                ? "Ready for tasks"
                : agent.enabled
                  ? "Connection needs attention"
                  : "Recruit this companion to start"}
            </h2>
          </div>
          <span
            className={`status-pill ${agent.enabled && agent.simulationAvailable ? "status-green" : "status-purple"}`}
          >
            {agent.archived
              ? "Archived"
              : agent.enabled && agent.simulationAvailable
                ? "Ready"
                : "Needs attention"}
          </span>
        </div>
        <p>
          {agent.enabled && agent.simulationAvailable
            ? "Choose a task to assign or adjust the profile’s permissions."
            : agent.simulationReason}
        </p>
        {runs[0] && (
          <Link className="secondary-button" href={`/runs/${runs[0].id}`}>
            {runs[0].status === "completed"
              ? "Review latest run"
              : "View latest run"}
          </Link>
        )}
      </section>
      <div className="panel crew-profile-panel">
        <span className="eyebrow">Purpose</span>
        <p>{agent.purpose}</p>
        <h2>Specialties</h2>
        <p>{agent.specialties.join(" · ")}</p>
        {specialties.length > 0 && (
          <details>
            <summary>Example tasks</summary>
            <ul>
              {specialties.slice(0, 2).map((s, i) => (
                <li key={s}>
                  {i === 0
                    ? "Draft a plan for "
                    : "Review the current project for "}
                  {s.toLowerCase()}.
                </li>
              ))}
            </ul>
          </details>
        )}
        <CrewProfileEditor agent={agent} assets={assets} />
        <CrewAssetCatalog initialAssets={assets} />
        <WorkflowPromptCatalog
          initialPrompts={promptCatalog.filter(
            (entry) => entry.key === "quest-assignment",
          )}
          companions={[{ id: agent.id, name: agent.name }]}
          initialCompanionId={agent.id}
        />
        <details className="crew-instructions">
          <summary>Runner and permissions</summary>
          <p>
            {agent.availabilityCheckedAt ? (
              <>
                Last worker report{" "}
                <time dateTime={agent.availabilityCheckedAt}>
                  {new Date(agent.availabilityCheckedAt).toLocaleString()}
                </time>
              </>
            ) : (
              "No worker report received"
            )}{" "}
            · <a href={"/crew/" + id}>Refresh availability</a>
          </p>
          {!agent.simulationAvailable && <p>{agent.simulationReason}</p>}
          <CompanionHarnessSetting
            key={agent.version}
            agent={agent}
            choices={harnessChoices}
          />
          <CrewGrantControls agent={agent} />
        </details>
        <div className="section-title">
          <h2>Runs</h2>
        </div>
        <nav aria-label="Filter companion history">
          {["all", "accepted", "revised", "failed"].map((state) => (
            <Link
              key={state}
              aria-current={state === (outcome ?? "all") ? "page" : undefined}
              href={"/crew/" + id + "?outcome=" + state}
            >
              {state}{" "}
            </Link>
          ))}
        </nav>
        {accepted && (
          <Link href={"/runs/" + accepted.id}>
            Accepted example · {accepted.questTitle}
          </Link>
        )}
        <SimulationHistory runs={filtered} />
      </div>
    </section>
  );
}
