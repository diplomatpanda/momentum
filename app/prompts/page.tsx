import Link from "next/link";
import { QuestPromptEditor } from "../../components/quest-prompt-editor";
import { getQuestAssignmentPrompt } from "../../lib/db/prompts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Prompts" };

export default async function PromptsPage() {
  const prompt = await getQuestAssignmentPrompt().catch(() => null);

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
    </>
  );
}
