import Link from "next/link";
import { listUnresolvedNoteRelations } from "../../../lib/db/note-relations";

export const metadata = { title: "Momentum · Unresolved note links" };
export const dynamic = "force-dynamic";

export default async function UnresolvedNoteLinksPage() {
  const result = await listUnresolvedNoteRelations().catch(() => null);
  return (
    <section className="library-detail note-context-page">
      <Link className="back-link" href="/library">
        Back to Library
      </Link>
      <section className="panel">
        <h1>Unresolved note links</h1>
        <p>Open a reference to inspect its source and any known candidates.</p>
        {!result ? (
          <p role="status">
            Unresolved note links are unavailable. Reload to try again.
          </p>
        ) : result.links.length === 0 ? (
          <p>No unresolved note links in the workspace.</p>
        ) : (
          <ul className="note-context-candidates">
            {result.links.map((link) => (
              <li key={link.id}>
                <Link href={`/library/relations/${link.id}`}>
                  {link.sourceTitle} → {link.rawTarget}
                </Link>
                {" · "}
                {link.targetStatus === "ambiguous"
                  ? "Multiple candidates"
                  : "Unresolved"}
              </li>
            ))}
          </ul>
        )}
        {result?.limited && (
          <p>Showing the first {result.links.length} references.</p>
        )}
      </section>
    </section>
  );
}
