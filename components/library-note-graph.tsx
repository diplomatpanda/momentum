import Link from "next/link";
import type { NoteRelationView } from "../lib/db/note-relations";

function relationText(view: NoteRelationView) {
  const relation = view.relation;
  const authored = [
    relation.rawTarget,
    relation.rawFragment ? `#${relation.rawFragment.replace(/^#/, "")}` : null,
  ]
    .filter(Boolean)
    .join("");
  return relation.rawLabel ? `${relation.rawLabel} · ${authored}` : authored;
}

function RelationRow({
  view,
  direction,
}: {
  view: NoteRelationView;
  direction: "forward" | "backlink";
}) {
  const relation = view.relation;
  const resolved =
    relation.targetStatus === "resolved"
      ? direction === "forward"
        ? view.target
        : view.source
      : null;
  return (
    <li className="note-graph-row">
      <span className="note-graph-copy">
        <span className="note-graph-authored">{relationText(view)}</span>
        <small>
          {direction === "forward" ? "Forward link" : "Backlink"} ·{" "}
          {relation.relationType}
        </small>
      </span>
      {resolved ? (
        <Link
          className="button button-ghost note-graph-target"
          href={`/library/${resolved.id}`}
        >
          {resolved.title}
        </Link>
      ) : (
        <span className="note-graph-state">
          {relation.targetStatus === "ambiguous"
            ? "Ambiguous target"
            : "Unresolved target"}
        </span>
      )}
      <Link
        className="note-graph-context"
        href={`/library/relations/${relation.id}`}
      >
        Context
      </Link>
      {relation.targetStatus !== "resolved" && view.candidates.length > 0 && (
        <span className="note-graph-candidates">
          Candidates:{" "}
          {view.candidates
            .map((candidate) => `${candidate.title} (${candidate.id})`)
            .join(", ")}
        </span>
      )}
    </li>
  );
}

export function LibraryNoteGraph({
  forward,
  backlinks,
  readError = false,
}: {
  forward: NoteRelationView[];
  backlinks: NoteRelationView[];
  readError?: boolean;
}) {
  if (!forward.length && !backlinks.length && !readError) return null;
  return (
    <section className="panel note-graph" aria-labelledby="note-graph-title">
      <div className="section-title">
        <h2 id="note-graph-title">Note links</h2>
        <span className="form-note">
          Original references stay attached to this Library item.
        </span>
      </div>
      {readError && (
        <div className="editor-callout editor-conflict" role="alert">
          <p>
            Some note links could not be read. An empty list does not mean links
            were removed.
          </p>
          <Link className="secondary-button" href="?retry=note-links">
            Retry note links
          </Link>
        </div>
      )}
      {forward.length > 0 && (
        <div className="note-graph-group">
          <h3>Forward links</h3>
          <ul className="note-graph-list">
            {forward.map((view) => (
              <RelationRow
                key={view.relation.id}
                view={view}
                direction="forward"
              />
            ))}
          </ul>
        </div>
      )}
      {backlinks.length > 0 && (
        <div className="note-graph-group">
          <h3>Backlinks</h3>
          <ul className="note-graph-list">
            {backlinks.map((view) => (
              <RelationRow
                key={view.relation.id}
                view={view}
                direction="backlink"
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
