import Link from "next/link";
import { notFound } from "next/navigation";
import { getNoteRelationContext } from "../../../../lib/db/note-relations";
import { isItemId } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Note relation" };

export default async function NoteRelationContextPage({
  params,
}: {
  params: Promise<{ relationId: string }>;
}) {
  const relationId = (await params).relationId;
  if (!isItemId(relationId)) notFound();
  const result = await getNoteRelationContext(relationId).catch(() => null);
  if (!result) notFound();
  const {
    relation,
    source,
    sourceContext,
    sourceStatus,
    target,
    candidates,
    targetContext,
  } = result;
  const resolved = relation.targetStatus === "resolved" && target;
  return (
    <main className="library-detail note-context-page">
      <Link className="back-link" href={`/library/${source.id}`}>
        Back to source note
      </Link>
      <section className="panel">
        <p className="eyebrow">Note context</p>
        <h1>{resolved ? target.title : "Unresolved note reference"}</h1>
        <p className="form-note">
          Authored reference:{" "}
          <code>
            {relation.rawTarget}
            {relation.rawFragment
              ? `#${relation.rawFragment.replace(/^#/, "")}`
              : ""}
          </code>
          {relation.rawLabel ? ` · ${relation.rawLabel}` : ""}
        </p>
        <details className="note-context-source">
          <summary>Source occurrence</summary>
          <p className="form-note">
            Source occurrence: {sourceStatus}
            {sourceContext.lineNumber
              ? ` · line ${sourceContext.lineNumber}`
              : " · occurrence not found"}
          </p>
          <pre aria-label="Original source context">
            {sourceContext.context.join("\n")}
          </pre>
        </details>
        {!resolved && (
          <>
            <p role="status">
              {relation.targetStatus === "ambiguous"
                ? "This reference has multiple canonical candidates."
                : "This reference is not resolved to a canonical target."}
            </p>
            {candidates.length > 0 && (
              <ul className="note-context-candidates">
                {candidates.map((candidate) => (
                  <li key={candidate.id}>
                    <Link href={`/library/${candidate.id}`}>
                      {candidate.title}
                    </Link>
                    {candidate.status === "archived" && " · Archived"}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {resolved && targetContext && (
          <div className="note-context-result">
            <p className="form-note">
              Anchor: {targetContext.status}
              {targetContext.lineNumber
                ? ` · line ${targetContext.lineNumber}`
                : ""}
            </p>
            <pre aria-label="Sanitized target context">
              {targetContext.context.join("\n")}
            </pre>
            <Link href={`/library/${target.id}`}>Open canonical target</Link>
          </div>
        )}
      </section>
    </main>
  );
}
