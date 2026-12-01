import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isItemId } from "../../../lib/db/http";
const deferCookie = "momentum_note_repair";
async function deferReference(form: FormData) {
  "use server";
  const jar = await cookies();
  const id = form.get("relationId");
  if (typeof id === "string" && isItemId(id)) {
    const existing = (jar.get(deferCookie)?.value ?? "")
      .split(".")
      .filter(isItemId);
    jar.set(deferCookie, [...new Set([...existing, id])].slice(-90).join("."), {
      path: "/library/relations",
      httpOnly: true,
      sameSite: "strict",
    });
  } else if (form.get("restart") === "1")
    jar.set(deferCookie, "", { path: "/library/relations", maxAge: 0 });
  revalidatePath("/library/relations");
  const query = new URLSearchParams(
    String(form.get("filters") ?? ""),
  ).toString();
  redirect("/library/relations" + (query ? "?" + query : ""));
}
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
  const targetQuery =
    typeof params.target === "string" ? params.target.trim() : "";
  const order = params.order === "unambiguous" ? "unambiguous" : "recent";
  const parsedPage = Number(params.page);
  const page =
    Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const folder = typeof params.folder === "string" ? params.folder.trim() : "";
  const candidateFilter =
    params.candidates === "with" || params.candidates === "without"
      ? params.candidates
      : undefined;
  const deferred = ((await cookies()).get(deferCookie)?.value ?? "")
    .split(".")
    .filter(isItemId);
  const result = await listUnresolvedNoteRelations({
    query,
    status,
    page,
    order,
    folder,
    candidateFilter,
    literal: targetQuery,
    deferred,
  }).catch(() => null);
  const filteredLinks = result?.links ?? [];
  const groupedTargets = Array.from(
    Map.groupBy(filteredLinks, (link) => link.rawTarget),
    ([target, links]) => ({ target, links, count: links[0].sourceCount }),
  );
  const href = (next: number) => {
    const nextParams = new URLSearchParams();
    if (query) nextParams.set("q", query);
    if (status) nextParams.set("status", status);
    if (targetQuery) nextParams.set("target", targetQuery);
    if (folder) nextParams.set("folder", folder);
    if (candidateFilter) nextParams.set("candidates", candidateFilter);
    if (order !== "recent") nextParams.set("order", order);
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
          <label>
            Source folder
            <input name="folder" type="search" defaultValue={folder} />
          </label>
          <label>
            Candidate matches
            <select name="candidates" defaultValue={candidateFilter ?? ""}>
              <option value="">Any</option>
              <option value="with">With candidates</option>
              <option value="without">Without candidates</option>
            </select>
          </label>
          <label>
            Target
            <input
              name="target"
              type="search"
              defaultValue={targetQuery}
              placeholder="Literal target"
            />
          </label>
          <label>
            Order
            <select name="order" defaultValue={order}>
              <option value="recent">Recent first</option>
              <option value="unambiguous">
                Start with unambiguous candidates
              </option>
            </select>
          </label>
          <button className="secondary-button" type="submit">
            Filter links
          </button>
        </form>
        {deferred.length > 0 && (
          <form action={deferReference}>
            <input
              type="hidden"
              name="filters"
              value={href(page).split("?")[1] ?? ""}
            />
            <input type="hidden" name="restart" value="1" />
            <button type="submit">
              Start next repair session · show deferred ({deferred.length})
            </button>
          </form>
        )}
        {!result ? (
          <p role="status">
            Unresolved note links are unavailable. Reload to try again.
          </p>
        ) : filteredLinks.length === 0 ? (
          <p>No unresolved note links in the workspace.</p>
        ) : (
          <ul className="note-context-candidates">
            {groupedTargets.map((group) => (
              <li key={group.target}>
                <strong>{group.target}</strong>
                <span className="form-note">
                  {" "}
                  · {group.count} source note{group.count === 1 ? "" : "s"}
                </span>
                <ul>
                  {group.links.map((link) => (
                    <li key={link.id}>
                      <Link href={`/library/relations/${link.id}`}>
                        {link.sourceTitle} → {link.rawLabel || link.rawTarget}
                      </Link>
                      {" · "}
                      {link.targetStatus === "ambiguous"
                        ? "Multiple candidates"
                        : "Unresolved"}
                      <form action={deferReference}>
                        <input
                          type="hidden"
                          name="filters"
                          value={href(page).split("?")[1] ?? ""}
                        />
                        <input
                          type="hidden"
                          name="relationId"
                          value={link.id}
                        />
                        <button type="submit">Defer until next session</button>
                      </form>
                      {link.likelyMatch && " · Likely match"}
                      {link.sourceExcerpt && (
                        <p className="note-context-excerpt">
                          {link.sourceExcerpt}
                        </p>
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
