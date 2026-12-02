import Link from "next/link";
import { QuestPromptEditor } from "../../components/quest-prompt-editor";
import { getQuestAssignmentPrompt } from "../../lib/db/prompts";
import { getWorkflowPromptCatalog } from "../../lib/db/prompts";
import { WorkflowPromptCatalog } from "../../components/workflow-prompt-catalog";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Prompts" };

export default async function PromptsPage() {
  const [prompt, catalog] = await Promise.all([
    getQuestAssignmentPrompt().catch(() => null),
    getWorkflowPromptCatalog().catch(() => []),
  ]);

  return (
    <>
      <div className="screen-heading prompt-heading">
        <h1>Task delegation</h1>
        <Link className="secondary-button" href="/settings">
          Back to Settings
        </Link>
      </div>
      {prompt ? (
        <QuestPromptEditor initialPrompt={prompt} />
      ) : (
        <p className="inline-error" role="alert">
          Prompts are unavailable. Reload to try again.
        </p>
      )}
      {catalog.length > 0 && (
        <WorkflowPromptCatalog
          initialPrompts={catalog.filter(
            (entry) => entry.key !== "quest-assignment",
          )}
        />
      )}
    </>
  );
}
