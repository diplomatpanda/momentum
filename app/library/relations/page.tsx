import Link from "next/link";
import { listUnresolvedNoteRelations } from "../../../lib/db/note-relations";

export const metadata = { title: "Momentum · Unresolved note links" };
export const dynamic = "force-dynamic";

export default async function UnresolvedNoteLinksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  const status =
    params.status === "ambiguous" || params.status === "unresolved"
      ? params.status
      : undefined;
  const parsedPage = Number(params.page);
  const page =
    Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const result = await listUnresolvedNoteRelations({
    query,
    status,
    page,
  }).catch(() => null);
  const href = (next: number) => {
    const nextParams = new URLSearchParams();
    if (query) nextParams.set("q", query);
    if (status) nextParams.set("status", status);
    if (next > 1) nextParams.set("page", String(next));
    const suffix = nextParams.toString();
    return suffix ? `/library/relations?${suffix}` : "/library/relations";
  };
  return (
    <section className="library-detail note-context-page">
      <Link className="back-link" href="/library">
        Back to Library
      </Link>
      <section className="panel">
        <h1>Unresolved note links</h1>
        <p>Open a reference to inspect its source and any known candidates.</p>
        <form className="note-context-filters" method="get">
          <label>
            Search source notes
            <input name="q" type="search" defaultValue={query} />
          </label>
          <label>
            Status
            <select name="status" defaultValue={status ?? ""}>
              <option value="">All unresolved</option>
              <option value="ambiguous">Multiple candidates</option>
              <option value="unresolved">No candidate</option>
            </select>
          </label>
          <button className="secondary-button" type="submit">
            Filter links
          </button>
        </form>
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
                  {link.sourceTitle} → {link.rawLabel || link.rawTarget}
                </Link>
                {" · "}
                {link.targetStatus === "ambiguous"
                  ? "Multiple candidates"
                  : "Unresolved"}
                {link.likelyMatch && " · Likely match"}
                {link.sourceExcerpt && (
                  <p className="note-context-excerpt">{link.sourceExcerpt}</p>
                )}
                {link.candidates.length > 0 && (
                  <ul className="note-context-candidate-evidence">
                    {link.candidates.map((candidate) => (
                      <li key={candidate.id}>
                        <Link href={`/library/${candidate.id}`}>
                          {candidate.title}
                        </Link>
                        {candidate.status !== "active" && " · Inactive"}
                        <span>{candidate.excerpt}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
        {result && (
          <nav
            className="note-context-pagination"
            aria-label="Unresolved link pages"
          >
            <span>
              {result.total} matching reference{result.total === 1 ? "" : "s"}
            </span>
            <Link
              aria-disabled={result.page <= 1}
              href={result.page <= 1 ? "#" : href(result.page - 1)}
            >
              Previous
            </Link>
            <span>Page {result.page}</span>
            <Link
              aria-disabled={!result.limited}
              href={result.limited ? href(result.page + 1) : "#"}
            >
              Next
            </Link>
          </nav>
        )}
      </section>
    </section>
  );
}
