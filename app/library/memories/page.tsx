import Link from "next/link";
import {
  retrieveMemories,
  parseMemoryDate,
  normalizeMemoryTag,
  listMemoryTargetChoices,
} from "../../../lib/db/memory";
import { isItemId } from "../../../lib/db/http";
import { listPersonOptions } from "../../../lib/db/people";
import { MemoryTargetPicker } from "../../../components/memory-target-picker";
import { MemoryDateRepair } from "../../../components/memory-date-repair";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Memories" };

function valueOf(value: string | string[] | undefined) {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function dateString(date: Date) {
  return date.toISOString().slice(0, 10);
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
  let choices: Awaited<ReturnType<typeof listMemoryTargetChoices>> = {
    projects: [],
    quests: [],
  };
  try {
    choices = await listMemoryTargetChoices();
  } catch {
    // Keep text and date filters usable if workspace choices are unavailable.
  }
  const { projects, quests } = choices;
  const selectedProject = projects.find((option) => option.id === project);
  const selectedQuest = quests.find((option) => option.id === quest);
  const projectFilter = selectedProject?.id ?? project;
  const questFilter = selectedQuest?.id ?? quest;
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
  let result = { items: [], limited: false, years: [] } as Awaited<
    ReturnType<typeof retrieveMemories>
  >;
  let unavailable = false;
  if (valid) {
    try {
      result = await retrieveMemories({
        q,
        tag: normalizedTag,
        project: projectFilter,
        quest: questFilter,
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
  const thisMonthStart = new Date();
  thisMonthStart.setUTCDate(1);
  const previousMonthStart = new Date(thisMonthStart);
  previousMonthStart.setUTCMonth(previousMonthStart.getUTCMonth() - 1);
  const removeFilterHref = (name: string | string[]) => {
    const next = new URLSearchParams(query);
    for (const key of Array.isArray(name) ? name : [name]) next.delete(key);
    const encoded = next.toString();
    return encoded ? `/library/memories?${encoded}` : "/library/memories";
  };
  const presetHref = (presetFrom: string, presetTo: string) => {
    const next = new URLSearchParams(query);
    next.set("from", presetFrom);
    next.set("to", presetTo);
    return `/library/memories?${next.toString()}`;
  };
  const clearHref = "/library/memories";
  const yearHref = (year: number) =>
    `/library/memories?${new URLSearchParams({
      ...(q ? { q } : {}),
      ...(tag ? { tag } : {}),
      ...(project ? { project } : {}),
      ...(quest ? { quest } : {}),
      ...(person ? { person } : {}),
      from: `${year}-01-01`,
      to: `${year}-12-31`,
    }).toString()}`;
  const relatedHref = (name: "project" | "person", id: string) => {
    const next = new URLSearchParams(query);
    next.set(name, id);
    return `/library/memories?${next.toString()}`;
  };
  const memoryGroups = result.items.reduce<
    Array<{ key: string; label: string; items: typeof result.items }>
  >((groups, item) => {
    const date = item.memoryDate ? new Date(item.memoryDate) : null;
    const key =
      date && !Number.isNaN(date.getTime())
        ? `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`
        : "undated";
    const label =
      key === "undated"
        ? "Date not set"
        : new Intl.DateTimeFormat("en", {
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          }).format(date!);
    const group = groups.find((candidate) => candidate.key === key);
    if (group) group.items.push(item);
    else groups.push({ key, label, items: [item] });
    return groups;
  }, []);
  memoryGroups.sort((left, right) =>
    left.key === "undated"
      ? 1
      : right.key === "undated"
        ? -1
        : right.key.localeCompare(left.key),
  );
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
        <MemoryTargetPicker
          key={`project:${project}`}
          name="project"
          label="Project"
          value={project}
          options={projects.map(({ id, name }) => ({ id, label: name }))}
        />
        <MemoryTargetPicker
          key={`quest:${quest}`}
          name="quest"
          label="Quest"
          value={quest}
          options={quests.map(({ id, title, projectName }) => ({
            id,
            label: projectName ? `${title} · ${projectName}` : title,
          }))}
        />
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
          <Link className="link-button" href={clearHref}>
            Clear all filters
          </Link>
        )}
      </form>
      <nav className="memory-presets" aria-label="Memory date presets">
        <span>Presets</span>
        <Link
          className={from === dateString(thisMonthStart) ? "active" : ""}
          href={presetHref(dateString(thisMonthStart), dateString(new Date()))}
        >
          This month
        </Link>
        <Link
          className={from === dateString(previousMonthStart) ? "active" : ""}
          href={presetHref(
            dateString(previousMonthStart),
            dateString(new Date(thisMonthStart.getTime() - 86400000)),
          )}
        >
          Last month
        </Link>
      </nav>
      {result.years.length > 0 && (
        <nav className="memory-years" aria-label="Memory years">
          <span>Years</span>
          {result.years.map((year) => (
            <Link key={year} href={yearHref(year)}>
              {year}
            </Link>
          ))}
        </nav>
      )}
      {query && (
        <div
          className="memory-active-filters"
          aria-label="Active memory filters"
        >
          <span>Active filters</span>
          {q && (
            <Link href={removeFilterHref("q")} aria-label="Remove text filter">
              Text: {q} ×
            </Link>
          )}
          {tag && (
            <Link href={removeFilterHref("tag")} aria-label="Remove tag filter">
              Tag: #{tag} ×
            </Link>
          )}
          {project && (
            <Link
              href={removeFilterHref("project")}
              aria-label="Remove project filter"
            >
              Project: {selectedProject?.name ?? "Unavailable"} ×
            </Link>
          )}
          {quest && (
            <Link
              href={removeFilterHref("quest")}
              aria-label="Remove quest filter"
            >
              Quest: {selectedQuest?.title ?? "Unavailable"} ×
            </Link>
          )}
          {person && (
            <Link
              href={removeFilterHref("person")}
              aria-label="Remove person filter"
            >
              Person:{" "}
              {people.find((option) => option.id === person)?.displayName ??
                "Unavailable"}{" "}
              ×
            </Link>
          )}
          {(from || to) && (
            <Link
              href={removeFilterHref(["from", "to"])}
              aria-label="Remove date filter"
            >
              Date: {from || "Any"} – {to || "Any"} ×
            </Link>
          )}
        </div>
      )}
      {valid && !unavailable && result.items.length > 0 && (
        <p className="form-note" role="status">
          {result.items.length}{" "}
          {result.items.length === 1 ? "memory" : "memories"} shown
        </p>
      )}
      {!valid && (
        <p className="workspace-notice" role="alert">
          Choose a project or quest from the searchable suggestions and use
          inclusive YYYY-MM-DD dates.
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
        {memoryGroups.map((group) => (
          <section
            className="memory-month"
            key={group.key}
            aria-labelledby={`memory-month-${group.key}`}
          >
            <h2 id={`memory-month-${group.key}`}>{group.label}</h2>
            {group.items.map((item) => (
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
                  <Link
                    className="secondary-button"
                    href={`/library/${item.id}`}
                  >
                    Open original
                  </Link>
                </div>
                {item.dateReview === "invalid-or-multiple" && (
                  <p className="workspace-notice">
                    Date needs review: multiple or invalid memory/date tags.
                  </p>
                )}
                {item.matchingPassage && (
                  <details className="memory-passage">
                    <summary>Show matching passage</summary>
                    <p>{item.matchingPassage}</p>
                  </details>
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
                {(item.relatedProjects.length > 0 ||
                  item.relatedPeople.length > 0) && (
                  <nav
                    className="memory-related"
                    aria-label="Related memory filters"
                  >
                    <strong>Related</strong>
                    {item.relatedProjects.map((related) => (
                      <Link
                        key={`project:${related.id}`}
                        href={relatedHref("project", related.id)}
                      >
                        Project: {related.name}
                      </Link>
                    ))}
                    {item.relatedPeople.map((related) => (
                      <Link
                        key={`person:${related.id}`}
                        href={relatedHref("person", related.id)}
                      >
                        Person: {related.name}
                      </Link>
                    ))}
                  </nav>
                )}
                {item.dateReview !== "valid" && (
                  <MemoryDateRepair
                    id={item.id}
                    version={item.version}
                    title={item.title}
                    body={item.body}
                    context={item.userComment}
                    tags={item.tags}
                  />
                )}
                <ul
                  className="memory-reasons"
                  aria-label="Why this memory matched"
                >
                  {item.reasons.map((reason) => (
                    <li key={`${reason.kind}:${reason.label}`}>
                      {reason.label}
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </section>
        ))}
      </div>
    </main>
  );
}
