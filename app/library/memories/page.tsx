import Link from "next/link";
import {
  retrieveMemories,
  parseMemoryDate,
  normalizeMemoryTag,
} from "../../../lib/db/memory";
import { isItemId } from "../../../lib/db/http";
import { listPersonOptions } from "../../../lib/db/people";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Memories" };

function valueOf(value: string | string[] | undefined) {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export default async function MemoriesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const q = valueOf(params.q).trim();
  const tag = valueOf(params.tag).trim().toLowerCase();
  const project = valueOf(params.project).trim();
  const quest = valueOf(params.quest).trim();
  const person = valueOf(params.person).trim();
  const from = valueOf(params.from).trim();
  const to = valueOf(params.to).trim();
  let normalizedTag: string | undefined;
  try {
    normalizedTag = tag ? normalizeMemoryTag(tag) : undefined;
  } catch {
    normalizedTag = undefined;
  }
  const valid =
    (!project || isItemId(project)) &&
    (!quest || isItemId(quest)) &&
    (!person || isItemId(person)) &&
    (!from || Boolean(parseMemoryDate(from))) &&
    (!to || Boolean(parseMemoryDate(to))) &&
    (!from || !to || from <= to) &&
    (!tag || Boolean(normalizedTag));
  let result = { items: [], limited: false } as Awaited<
    ReturnType<typeof retrieveMemories>
  >;
  let unavailable = false;
  if (valid) {
    try {
      result = await retrieveMemories({
        q,
        tag: normalizedTag,
        project,
        quest,
        person,
        from,
        to,
      });
    } catch {
      unavailable = true;
    }
  }
  let people: Awaited<ReturnType<typeof listPersonOptions>> = [];
  try {
    people = await listPersonOptions();
  } catch {
    // Keep the existing memory results usable if the selector source is down.
  }
  const selectedPersonAvailable = people.some((option) => option.id === person);
  const query = new URLSearchParams({
    ...(q ? { q } : {}),
    ...(tag ? { tag } : {}),
    ...(project ? { project } : {}),
    ...(quest ? { quest } : {}),
    ...(person ? { person } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  }).toString();
  return (
    <main className="memory-page">
      <div className="screen-heading">
        <div>
          <div className="eyebrow">Saved material</div>
          <h1>Memories</h1>
          <p className="screen-description">
            Active Library notes tagged memory, with their original context.
          </p>
        </div>
        <Link className="secondary-button" href="/library">
          Back to Library
        </Link>
      </div>
      <form className="memory-filters" method="get" aria-label="Memory filters">
        <label>
          Text
          <input name="q" defaultValue={q} placeholder="Search memory text" />
        </label>
        <label>
          Exact tag
          <input name="tag" defaultValue={tag} placeholder="memory" />
        </label>
        <label>
          Project ID
          <input name="project" defaultValue={project} />
        </label>
        <label>
          Quest ID
          <input name="quest" defaultValue={quest} />
        </label>
        <label>
          Person
          <select name="person" defaultValue={person}>
            <option value="">All people</option>
            {person && isItemId(person) && !selectedPersonAvailable && (
              <option value={person} disabled>
                Selected person unavailable
              </option>
            )}
            {people.map((option) => (
              <option key={option.id} value={option.id}>
                {option.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          From
          <input name="from" type="date" defaultValue={from} />
        </label>
        <label>
          To
          <input name="to" type="date" defaultValue={to} />
        </label>
        <button className="primary-button" type="submit">
          Filter memories
        </button>
        {query && (
          <Link className="link-button" href="/library/memories">
            Clear
          </Link>
        )}
      </form>
      {!valid && (
        <p className="workspace-notice" role="alert">
          Use valid project, quest, or person IDs and inclusive YYYY-MM-DD
          dates.
        </p>
      )}
      {unavailable && (
        <p className="workspace-notice" role="alert">
          Memories are unavailable. Reload to try again.
        </p>
      )}
      {valid && !unavailable && !result.items.length && (
        <div className="empty-note">
          <strong>No memories matched.</strong>
          <span>
            Only active Note items with the exact memory tag appear here.
          </span>
        </div>
      )}
      {result.limited && (
        <p className="form-note" role="status">
          Showing the first 25 matching memories.
        </p>
      )}
      <div className="memory-list">
        {result.items.map((item) => (
          <article className="panel memory-card" key={item.id}>
            <div className="memory-card-heading">
              <div>
                <div className="eyebrow">
                  Memory · {item.memoryDate ?? "Date not set"}
                </div>
                <h2>
                  <Link href={`/library/${item.id}`}>{item.title}</Link>
                </h2>
              </div>
              <Link className="secondary-button" href={`/library/${item.id}`}>
                Open original
              </Link>
            </div>
            {item.dateReview === "invalid-or-multiple" && (
              <p className="workspace-notice">
                Date needs review: multiple or invalid memory/date tags.
              </p>
            )}
            <p className="memory-body">{item.body}</p>
            {item.userComment && (
              <p className="memory-context">
                <strong>Original context:</strong> {item.userComment}
              </p>
            )}
            {item.originalUrl && (
              <p className="memory-context">
                <strong>Original source:</strong>{" "}
                <a href={item.originalUrl}>{item.originalUrl}</a>
              </p>
            )}
            <ul className="memory-reasons" aria-label="Why this memory matched">
              {item.reasons.map((reason) => (
                <li key={`${reason.kind}:${reason.label}`}>{reason.label}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </main>
  );
}
