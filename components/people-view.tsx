"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";

type ContactChannel = { kind: string; value: string; label?: string };
type Person = {
  id: string;
  requestId: string;
  displayName: string;
  organization: string | null;
  notes: string;
  version: number;
  contactChannels: ContactChannel[];
  aliases: Array<{ alias: string }>;
};
type Candidate = {
  id: string;
  leftDisplayName: string;
  rightDisplayName: string;
  evidence: Array<{ normalizedValue: string }>;
  status: "pending" | "keep_separate" | "approval_for_later_merge";
  version: number;
};

type Draft = {
  displayName: string;
  aliases: string;
  organization: string;
  notes: string;
  contactChannels: ContactChannel[];
};
type EditorState = {
  mode: "create" | "edit";
  personId?: string;
  version?: number;
  draft: Draft;
  touched: Set<string>;
  error: string | null;
  conflict: Person | null;
  saving: boolean;
};

const emptyDraft = (): Draft => ({
  displayName: "",
  aliases: "",
  organization: "",
  notes: "",
  contactChannels: [],
});

function draftForPerson(person: Person): Draft {
  return {
    displayName: person.displayName,
    aliases: person.aliases.map((alias) => alias.alias).join(", "),
    organization: person.organization ?? "",
    notes: person.notes,
    contactChannels: person.contactChannels.map((channel) => ({ ...channel })),
  };
}

function aliasesFromDraft(value: string) {
  return [
    ...new Set(
      value
        .split(/[,\n]/)
        .map((alias) => alias.trim())
        .filter(Boolean),
    ),
  ];
}

function channelsFromDraft(channels: ContactChannel[]) {
  return channels
    .map((channel) => ({
      kind: channel.kind.trim(),
      value: channel.value.trim(),
      ...(channel.label?.trim() ? { label: channel.label.trim() } : {}),
    }))
    .filter((channel) => channel.kind && channel.value);
}

function editorError(status: number, fallback: string) {
  if (status === 403)
    return "This write was not allowed. Keep the Library open and try again.";
  if (status === 409)
    return "This person changed elsewhere. Review the latest record before saving.";
  return fallback;
}

function PersonEditor({
  editor,
  setEditor,
  onSubmit,
  onCancel,
}: {
  editor: EditorState;
  setEditor: Dispatch<SetStateAction<EditorState | null>>;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const setField = <K extends keyof Draft>(field: K, value: Draft[K]) =>
    setEditor((current) =>
      current
        ? {
            ...current,
            draft: { ...current.draft, [field]: value },
            touched: new Set(current.touched).add(field),
            error: null,
            conflict: null,
          }
        : current,
    );
  const channels = editor.draft.contactChannels;
  return (
    <section
      className="people-editor panel"
      aria-labelledby="person-editor-title"
    >
      <h3 id="person-editor-title" tabIndex={-1} ref={heading}>
        {editor.mode === "create" ? "Add person" : "Edit person"}
      </h3>
      <p className="muted">
        Private identity details stay in Momentum. Nothing is sent or contacted
        from here.
      </p>
      {editor.error && (
        <div className="demo-callout" role="alert">
          {editor.error}
        </div>
      )}
      {editor.conflict && (
        <div className="editor-callout editor-conflict" role="alert">
          <p>
            This record changed elsewhere. Latest saved name:{" "}
            <strong>{editor.conflict.displayName}</strong> (version{" "}
            {editor.conflict.version}).
          </p>
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              setEditor((current) =>
                current
                  ? {
                      ...current,
                      version: editor.conflict?.version,
                      draft: editor.conflict
                        ? draftForPerson(editor.conflict)
                        : current.draft,
                      touched: new Set(),
                      conflict: null,
                      error: null,
                    }
                  : current,
              )
            }
          >
            Load latest
          </button>
        </div>
      )}
      <form
        className="people-editor-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      >
        <div className="people-editor-grid">
          <label htmlFor="person-display-name">Display name</label>
          <input
            id="person-display-name"
            value={editor.draft.displayName}
            onChange={(event) => setField("displayName", event.target.value)}
            autoComplete="off"
            required
            aria-describedby="person-editor-help"
          />
          <label htmlFor="person-aliases">Aliases</label>
          <input
            id="person-aliases"
            value={editor.draft.aliases}
            onChange={(event) => setField("aliases", event.target.value)}
            placeholder="Comma-separated names"
            autoComplete="off"
          />
          <label htmlFor="person-organization">Organization (optional)</label>
          <input
            id="person-organization"
            value={editor.draft.organization}
            onChange={(event) => setField("organization", event.target.value)}
            autoComplete="organization"
          />
          <label htmlFor="person-notes">Private notes</label>
          <textarea
            id="person-notes"
            value={editor.draft.notes}
            onChange={(event) => setField("notes", event.target.value)}
            rows={3}
          />
        </div>
        <fieldset className="people-contact-editor">
          <legend>Contact channels (optional)</legend>
          {channels.map((channel, index) => (
            <div
              className="people-contact-row"
              key={`${index}-${channel.kind}`}
            >
              <label
                className="sr-only"
                htmlFor={`person-contact-kind-${index}`}
              >
                Contact type {index + 1}
              </label>
              <input
                id={`person-contact-kind-${index}`}
                value={channel.kind}
                placeholder="Type"
                onChange={(event) => {
                  const next = channels.map((item, itemIndex) =>
                    itemIndex === index
                      ? { ...item, kind: event.target.value }
                      : item,
                  );
                  setField("contactChannels", next);
                }}
              />
              <label
                className="sr-only"
                htmlFor={`person-contact-value-${index}`}
              >
                Contact value {index + 1}
              </label>
              <input
                id={`person-contact-value-${index}`}
                value={channel.value}
                placeholder="Value"
                onChange={(event) => {
                  const next = channels.map((item, itemIndex) =>
                    itemIndex === index
                      ? { ...item, value: event.target.value }
                      : item,
                  );
                  setField("contactChannels", next);
                }}
              />
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  setField(
                    "contactChannels",
                    channels.filter((_, itemIndex) => itemIndex !== index),
                  )
                }
              >
                Remove
              </button>
            </div>
          ))}
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              setField("contactChannels", [
                ...channels,
                { kind: "", value: "" },
              ])
            }
          >
            Add contact channel
          </button>
        </fieldset>
        <p id="person-editor-help" className="form-note">
          Aliases replace the saved alias list when edited. Clear the field to
          remove all aliases.
        </p>
        <div className="people-actions">
          <button
            type="submit"
            className="primary-button"
            disabled={editor.saving}
          >
            {editor.saving
              ? "Saving…"
              : editor.mode === "create"
                ? "Save person"
                : "Save changes"}
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={onCancel}
            disabled={editor.saving}
          >
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}

export function PeopleView() {
  const [people, setPeople] = useState<Person[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editor, setEditor] = useState<EditorState | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const [peopleResponse, candidateResponse] = await Promise.all([
        fetch("/api/people", { cache: "no-store", signal }),
        fetch("/api/people/candidates", { cache: "no-store", signal }),
      ]);
      if (!peopleResponse.ok || !candidateResponse.ok)
        throw new Error("People could not be loaded.");
      const peopleBody = (await peopleResponse.json()) as { people: Person[] };
      const candidateBody = (await candidateResponse.json()) as {
        candidates: Candidate[];
      };
      setPeople(peopleBody.people);
      setCandidates(candidateBody.candidates);
      setError(null);
    } catch (cause) {
      if ((cause as { name?: string }).name !== "AbortError")
        setError("People could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);

  const beginCreate = () =>
    setEditor({
      mode: "create",
      draft: emptyDraft(),
      touched: new Set(),
      error: null,
      conflict: null,
      saving: false,
    });
  const beginEdit = (person: Person) =>
    setEditor({
      mode: "edit",
      personId: person.id,
      version: person.version,
      draft: draftForPerson(person),
      touched: new Set(),
      error: null,
      conflict: null,
      saving: false,
    });

  const saveEditor = async () => {
    if (!editor) return;
    const displayName = editor.draft.displayName.trim();
    if (!displayName) {
      setEditor((current) =>
        current ? { ...current, error: "Enter a display name." } : current,
      );
      return;
    }
    setEditor((current) =>
      current ? { ...current, saving: true, error: null } : current,
    );
    const aliases = aliasesFromDraft(editor.draft.aliases);
    const contactChannels = channelsFromDraft(editor.draft.contactChannels);
    const payload: Record<string, unknown> =
      editor.mode === "create"
        ? { requestId: createBrowserRequestId(), displayName }
        : { version: editor.version };
    if (editor.mode === "create") {
      if (editor.draft.aliases.trim()) payload.aliases = aliases;
      if (editor.draft.organization.trim())
        payload.organization = editor.draft.organization.trim();
      if (editor.draft.notes.trim()) payload.notes = editor.draft.notes.trim();
      if (editor.touched.has("contactChannels"))
        payload.contactChannels = contactChannels;
    } else {
      if (editor.touched.has("displayName")) payload.displayName = displayName;
      if (editor.touched.has("aliases")) payload.aliases = aliases;
      if (editor.touched.has("organization"))
        payload.organization = editor.draft.organization.trim() || null;
      if (editor.touched.has("notes")) payload.notes = editor.draft.notes;
      if (editor.touched.has("contactChannels"))
        payload.contactChannels = contactChannels;
    }
    const response = await fetch(
      editor.mode === "create"
        ? "/api/people"
        : `/api/people/${editor.personId}`,
      {
        method: editor.mode === "create" ? "POST" : "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const body = (await response.json().catch(() => ({}))) as {
      error?: string;
      person?: Person;
    };
    if (!response.ok) {
      setEditor((current) =>
        current
          ? {
              ...current,
              saving: false,
              error: editorError(
                response.status,
                body.error ?? "The person could not be saved.",
              ),
              conflict:
                response.status === 409 && body.person ? body.person : null,
            }
          : current,
      );
      return;
    }
    setEditor(null);
    await load();
  };

  const decide = async (
    candidate: Candidate,
    decision: "keep_separate" | "approval_for_later_merge",
  ) => {
    const response = await fetch(`/api/people/candidates/${candidate.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestId: createBrowserRequestId(),
        version: candidate.version,
        decision,
      }),
    });
    if (!response.ok) {
      setError(
        response.status === 409
          ? "This identity review changed elsewhere. Reload to review it again."
          : "The identity decision could not be saved.",
      );
      return;
    }
    await load();
  };

  return (
    <section className="people-view" aria-label="People">
      <div className="people-intro">
        <div>
          <span className="eyebrow">PRIVATE LIBRARY</span>
          <h2>People</h2>
          <p>
            Names, notes, and contact details stay here until you explicitly use
            them.
          </p>
        </div>
        <button className="primary-button" type="button" onClick={beginCreate}>
          Add person
        </button>
      </div>
      {editor && (
        <PersonEditor
          editor={editor}
          setEditor={setEditor}
          onSubmit={() => void saveEditor()}
          onCancel={() => setEditor(null)}
        />
      )}
      {loading && (
        <p className="form-note" role="status">
          Loading people…
        </p>
      )}
      {error && (
        <div className="demo-callout" role="alert">
          <strong>People view unavailable.</strong>
          <span>{error}</span>
          <button className="secondary-button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {!loading && !error && candidates.length > 0 && (
        <section
          className="people-review panel"
          aria-labelledby="people-review-title"
        >
          <span className="eyebrow">IDENTITY REVIEW</span>
          <h3 id="people-review-title">Possible matches</h3>
          <p className="muted">
            No person IDs or links change automatically. Choose a decision for
            each pair.
          </p>
          {candidates.map((candidate) => (
            <article className="people-candidate" key={candidate.id}>
              <strong>
                {candidate.leftDisplayName} · {candidate.rightDisplayName}
              </strong>
              <span className="muted">
                {candidate.evidence
                  .map((item) => item.normalizedValue)
                  .join(" · ")}
              </span>
              <span className="item-kind">
                Status: {candidate.status.replaceAll("_", " ")}
              </span>
              {candidate.status === "pending" && (
                <div className="people-actions">
                  <button
                    className="secondary-button"
                    onClick={() => void decide(candidate, "keep_separate")}
                  >
                    Keep separate
                  </button>
                  <button
                    className="secondary-button"
                    onClick={() =>
                      void decide(candidate, "approval_for_later_merge")
                    }
                  >
                    Approve for later merge
                  </button>
                </div>
              )}
            </article>
          ))}
        </section>
      )}
      {!loading && !error && people.length === 0 && !editor && (
        <div className="empty-note">
          <strong>No people yet</strong>
          <span>People records added from the Library will appear here.</span>
        </div>
      )}
      {!loading && !error && people.length > 0 && (
        <div className="people-grid">
          {people.map((person) => (
            <article className="people-card panel" key={person.id}>
              <div className="people-card-heading">
                <div>
                  <span className="eyebrow">PERSON</span>
                  <h3>{person.displayName}</h3>
                </div>
                {person.organization && (
                  <span className="item-project">{person.organization}</span>
                )}
              </div>
              {person.aliases.length > 0 && (
                <p>
                  <strong>Also known as:</strong>{" "}
                  {person.aliases.map((alias) => alias.alias).join(", ")}
                </p>
              )}
              <p>
                <strong>Private notes:</strong> {person.notes || "None"}
              </p>
              {person.contactChannels.length > 0 && (
                <div>
                  <strong>Contact details</strong>
                  <ul>
                    {person.contactChannels.map((channel) => (
                      <li key={`${channel.kind}:${channel.value}`}>
                        {channel.label
                          ? `${channel.label}: `
                          : `${channel.kind}: `}
                        {channel.value}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <button
                type="button"
                className="secondary-button"
                onClick={() => beginEdit(person)}
              >
                Edit person
              </button>
              {editor?.mode === "edit" && editor.personId === person.id && (
                <span className="form-note" role="status">
                  Editing version {person.version}
                </span>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
