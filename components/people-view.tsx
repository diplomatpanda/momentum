"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import Link from "next/link";
import { createBrowserRequestId } from "../lib/browser-request-id";
import type {
  FollowUpListRow,
  FollowUpListView,
} from "../lib/db/people-follow-ups";
import { PeopleFollowUpPanel as FollowUpPanel } from "./people-follow-up-panel";

type ContactChannel = { kind: string; value: string; label?: string };
type Person = {
  id: string;
  requestId: string;
  displayName: string;
  organization: string | null;
  notes: string;
  nextFollowUpOn?: string | null;
  version: number;
  contactChannels: ContactChannel[];
  aliases: Array<{ alias: string }>;
};
type Interaction = {
  id: string;
  occurredAt: string;
  summary: string;
  channel: string;
  followUpOn: string | null;
  followUpStatus: "none" | "pending" | "snoozed" | "completed";
  followUpSnoozedUntil: string | null;
  followUpCompletedAt: string | null;
  sourceItemId: string | null;
  sourceItemVersion: number | null;
  version: number;
  provenanceCount: number;
};
type RelatedWork = {
  id: string;
  targetId: string;
  title: string;
  status: string | null;
  state: string | null;
  version: number;
  createdAt: string;
};
type RelationshipGroups = {
  library: RelatedWork[];
  projects: RelatedWork[];
  quests: RelatedWork[];
};
type TargetOption = {
  id: string;
  title: string;
  kind?: string;
  version?: number;
  excerpt?: string;
  unavailableReason?: string;
};
type LinkRequest = {
  requestId: string;
  targetKind: "library" | "project" | "quest";
  targetId: string;
};
type RemovalRequest = {
  requestId: string;
  relationshipId: string;
  version: number;
};
type InteractionDraft = {
  occurredAt: string;
  channel: string;
  summary: string;
  followUpOn: string;
  sourceItemId: string;
  sourceItemVersion: number | null;
};
type InteractionForm = {
  mode: "create" | "edit";
  requestId?: string;
  interactionId?: string;
  version?: number;
  draft: InteractionDraft;
  error: string | null;
  conflict: Interaction | null;
  saving: boolean;
};
type PersonFollowUpAction = "complete" | "snooze" | "reschedule";
type PersonDetail = {
  interactions: Interaction[];
  relationships: RelationshipGroups;
  loading: boolean;
  error: string | null;
  form: InteractionForm | null;
  linkKind: "library" | "project" | "quest";
  linkTargetId: string;
  linkError: string | null;
  status: string | null;
  linkRequest: LinkRequest | null;
  removalRequest: RemovalRequest | null;
  linking: boolean;
  removingId: string | null;
  removingBusy: boolean;
  followUpPendingId: string | null;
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

function safeMutationError(
  status: number,
  serverMessage: string | undefined,
  fallback: string,
) {
  return status >= 500 ? fallback : (serverMessage ?? fallback);
}

function localDateTime(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isoDateTime(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function formatDateTime(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
}

function followUpStatusLabel(status: Interaction["followUpStatus"]) {
  if (status === "pending") return "Pending";
  if (status === "snoozed") return "Snoozed";
  if (status === "completed") return "Completed";
  return "No follow-up";
}

function blankInteractionDraft(): InteractionDraft {
  return {
    occurredAt: localDateTime(new Date()),
    channel: "",
    summary: "",
    followUpOn: "",
    sourceItemId: "",
    sourceItemVersion: null,
  };
}

function interactionDraftFor(item: Interaction): InteractionDraft {
  return {
    occurredAt: localDateTime(item.occurredAt),
    channel: item.channel,
    summary: item.summary,
    followUpOn: item.followUpOn ?? "",
    sourceItemId: item.sourceItemId ?? "",
    sourceItemVersion: item.sourceItemVersion,
  };
}

function emptyGroups(): RelationshipGroups {
  return { library: [], projects: [], quests: [] };
}

function emptyPersonDetail(): PersonDetail {
  return {
    interactions: [],
    relationships: emptyGroups(),
    loading: true,
    error: null,
    form: null,
    linkKind: "library",
    linkTargetId: "",
    linkError: null,
    status: null,
    linkRequest: null,
    removalRequest: null,
    linking: false,
    removingId: null,
    removingBusy: false,
    followUpPendingId: null,
  };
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

function PersonDetailPanel({
  person,
  detail,
  sources,
  targets,
  targetsError,
  onStartCreate,
  onCancel,
  onStartEdit,
  onDraftChange,
  onSave,
  onFollowUpAction,
  onLoadLatest,
  onRetryDraft,
  onLinkKindChange,
  onLinkTargetChange,
  onTargetSearch,
  onLink,
  onRetryTargets,
  onRemoveRequest,
  onRemoveCancel,
  onRemoveConfirm,
}: {
  person: Person;
  detail: PersonDetail;
  sources: TargetOption[];
  targets: Record<"library" | "project" | "quest", TargetOption[]>;
  targetsError: string | null;
  onStartCreate: (opener: HTMLButtonElement) => void;
  onCancel: () => void;
  onStartEdit: (interaction: Interaction, opener: HTMLButtonElement) => void;
  onDraftChange: <K extends keyof InteractionDraft>(
    field: K,
    value: InteractionDraft[K],
  ) => void;
  onSave: () => void;
  onFollowUpAction: (
    interaction: Interaction,
    action: PersonFollowUpAction,
    date?: string,
  ) => void;
  onLoadLatest: () => void;
  onRetryDraft: () => void;
  onLinkKindChange: (kind: "library" | "project" | "quest") => void;
  onLinkTargetChange: (targetId: string) => void;
  onTargetSearch: (kind: PersonDetail["linkKind"], query: string) => void;
  onLink: () => void;
  onRetryTargets: () => void;
  onRemoveRequest: (relationship: RelatedWork) => void;
  onRemoveCancel: () => void;
  onRemoveConfirm: (relationship: RelatedWork) => void;
}) {
  const form = detail.form;
  const [targetQuery, setTargetQuery] = useState("");
  const options = targets[detail.linkKind].filter(
    (option) =>
      !targetQuery.trim() ||
      option.title
        .toLocaleLowerCase()
        .includes(targetQuery.trim().toLocaleLowerCase()),
  );
  const [followUpDates, setFollowUpDates] = useState<Record<string, string>>(
    {},
  );
  const editingInteraction =
    form?.mode === "edit"
      ? detail.interactions.find((item) => item.id === form.interactionId)
      : null;
  const removeConfirmRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (detail.removingId) removeConfirmRef.current?.focus();
  }, [detail.removingId]);
  useEffect(() => {
    if (detail.status) statusRef.current?.focus();
  }, [detail.status]);
  useEffect(() => {
    if (!form) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [form, onCancel]);
  const sourceTitle = (sourceId: string | null) =>
    sources.find((source) => source.id === sourceId)?.title ?? "Library note";
  return (
    <section
      id={`person-detail-${person.id}`}
      className="people-detail"
      aria-labelledby={`person-detail-title-${person.id}`}
    >
      {detail.loading && (
        <p className="form-note" role="status">
          Loading interactions and related work…
        </p>
      )}
      {detail.error && (
        <div className="editor-callout editor-conflict" role="alert">
          {detail.error}
        </div>
      )}
      {detail.status && (
        <p
          className="form-note"
          role="status"
          aria-live="polite"
          tabIndex={-1}
          ref={statusRef}
        >
          {detail.status}
        </p>
      )}
      {!detail.loading && !detail.error && (
        <>
          <div className="people-detail-grid">
            <section
              className="people-detail-section"
              aria-labelledby={`person-detail-title-${person.id}`}
            >
              <div className="people-detail-heading">
                <div>
                  <span className="eyebrow">RECENT</span>
                  <h4 id={`person-detail-title-${person.id}`}>Interactions</h4>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={(event) => onStartCreate(event.currentTarget)}
                >
                  Add interaction
                </button>
              </div>
              {detail.interactions.length === 0 && !form && (
                <p className="empty-note">No interactions recorded yet.</p>
              )}
              <div className="interaction-list">
                {detail.interactions.map((interaction) => (
                  <article className="interaction-card" key={interaction.id}>
                    <div className="interaction-card-heading">
                      <strong>{formatDateTime(interaction.occurredAt)}</strong>
                      <span className="item-kind">{interaction.channel}</span>
                    </div>
                    <p>{interaction.summary}</p>
                    {interaction.followUpStatus !== "none" && (
                      <div className="interaction-follow-up-state">
                        <span className="form-note">
                          Follow-up:{" "}
                          {followUpStatusLabel(interaction.followUpStatus)}
                          {interaction.followUpOn
                            ? ` · ${interaction.followUpOn}`
                            : ""}
                        </span>
                        {interaction.followUpStatus === "snoozed" &&
                          interaction.followUpSnoozedUntil && (
                            <span className="form-note">
                              Snoozed until{" "}
                              <time dateTime={interaction.followUpSnoozedUntil}>
                                {interaction.followUpSnoozedUntil}
                              </time>
                            </span>
                          )}
                        {interaction.followUpStatus === "completed" &&
                          interaction.followUpCompletedAt && (
                            <span className="form-note">
                              Completed{" "}
                              {formatDateTime(interaction.followUpCompletedAt)}
                            </span>
                          )}
                        {interaction.followUpStatus !== "completed" && (
                          <>
                            <label
                              className="form-note"
                              htmlFor={`person-follow-up-date-${interaction.id}`}
                            >
                              New action date
                            </label>
                            <input
                              id={`person-follow-up-date-${interaction.id}`}
                              type="date"
                              value={
                                followUpDates[interaction.id] ??
                                interaction.followUpSnoozedUntil ??
                                ""
                              }
                              disabled={
                                detail.followUpPendingId === interaction.id
                              }
                              onChange={(event) =>
                                setFollowUpDates((current) => ({
                                  ...current,
                                  [interaction.id]: event.target.value,
                                }))
                              }
                            />
                            <div className="people-actions">
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={detail.followUpPendingId !== null}
                                onClick={() =>
                                  onFollowUpAction(interaction, "complete")
                                }
                              >
                                Complete
                              </button>
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={
                                  detail.followUpPendingId !== null ||
                                  !followUpDates[interaction.id]
                                }
                                onClick={() =>
                                  onFollowUpAction(
                                    interaction,
                                    "snooze",
                                    followUpDates[interaction.id],
                                  )
                                }
                              >
                                Snooze
                              </button>
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={
                                  detail.followUpPendingId !== null ||
                                  !followUpDates[interaction.id]
                                }
                                onClick={() =>
                                  onFollowUpAction(
                                    interaction,
                                    "reschedule",
                                    followUpDates[interaction.id],
                                  )
                                }
                              >
                                Reschedule
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                    {interaction.sourceItemId && (
                      <Link
                        className="people-source-link"
                        href={`/library/${interaction.sourceItemId}`}
                      >
                        Source note: {sourceTitle(interaction.sourceItemId)}
                      </Link>
                    )}
                    {interaction.provenanceCount > 0 && (
                      <span className="form-note">
                        {interaction.provenanceCount} source evidence item
                        {interaction.provenanceCount === 1 ? "" : "s"}
                      </span>
                    )}
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={(event) =>
                        onStartEdit(interaction, event.currentTarget)
                      }
                    >
                      Edit interaction
                    </button>
                  </article>
                ))}
              </div>
              {form && (
                <form
                  className="interaction-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    onSave();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      onCancel();
                    }
                  }}
                >
                  <h5>
                    {form.mode === "create"
                      ? "New interaction"
                      : "Edit interaction"}
                  </h5>
                  {form.error && !form.conflict && (
                    <div className="demo-callout" role="alert">
                      {form.error}
                    </div>
                  )}
                  {form.conflict && (
                    <div
                      className="editor-callout editor-conflict"
                      role="alert"
                    >
                      <p>
                        This interaction changed elsewhere (version{" "}
                        {form.conflict.version}). Your draft is preserved.
                      </p>
                      <div className="people-actions">
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={onLoadLatest}
                        >
                          Load latest
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={onRetryDraft}
                        >
                          Retry my draft
                        </button>
                      </div>
                    </div>
                  )}
                  <label htmlFor={`interaction-date-${person.id}`}>
                    Occurred at
                  </label>
                  <input
                    id={`interaction-date-${person.id}`}
                    type="datetime-local"
                    value={form.draft.occurredAt}
                    onChange={(event) =>
                      onDraftChange("occurredAt", event.target.value)
                    }
                    required
                  />
                  <label htmlFor={`interaction-channel-${person.id}`}>
                    Channel
                  </label>
                  <input
                    id={`interaction-channel-${person.id}`}
                    value={form.draft.channel}
                    onChange={(event) =>
                      onDraftChange("channel", event.target.value)
                    }
                    placeholder="Call, email, note…"
                    maxLength={80}
                    required
                  />
                  <label htmlFor={`interaction-summary-${person.id}`}>
                    Summary
                  </label>
                  <textarea
                    id={`interaction-summary-${person.id}`}
                    value={form.draft.summary}
                    onChange={(event) =>
                      onDraftChange("summary", event.target.value)
                    }
                    rows={3}
                    maxLength={10000}
                    required
                  />
                  {form.mode === "create" ? (
                    <>
                      <label htmlFor={`interaction-follow-up-${person.id}`}>
                        Follow-up date (optional)
                      </label>
                      <input
                        id={`interaction-follow-up-${person.id}`}
                        type="date"
                        value={form.draft.followUpOn}
                        onChange={(event) =>
                          onDraftChange("followUpOn", event.target.value)
                        }
                      />
                    </>
                  ) : (
                    <div className="interaction-follow-up-state">
                      <span className="form-note">
                        Follow-up:{" "}
                        {editingInteraction
                          ? followUpStatusLabel(
                              editingInteraction.followUpStatus,
                            )
                          : "Current state unavailable"}
                        {editingInteraction?.followUpOn
                          ? ` · ${editingInteraction.followUpOn}`
                          : ""}
                      </span>
                      <span className="form-note">
                        Use the follow-up controls on this interaction card.
                      </span>
                    </div>
                  )}
                  <label htmlFor={`interaction-source-${person.id}`}>
                    Source note (optional)
                  </label>
                  <select
                    id={`interaction-source-${person.id}`}
                    value={form.draft.sourceItemId}
                    onChange={(event) => {
                      const sourceItemId = event.target.value;
                      onDraftChange("sourceItemId", sourceItemId);
                      onDraftChange(
                        "sourceItemVersion",
                        sourceItemId
                          ? (sources.find((item) => item.id === sourceItemId)
                              ?.version ?? null)
                          : null,
                      );
                    }}
                  >
                    <option value="">No source note</option>
                    {form.draft.sourceItemId &&
                      !sources.some(
                        (source) => source.id === form.draft.sourceItemId,
                      ) && (
                        <option value={form.draft.sourceItemId}>
                          Selected source unavailable · v
                          {form.draft.sourceItemVersion ?? "?"}
                        </option>
                      )}
                    {sources
                      .filter((source) => source.kind === "Note")
                      .map((source) => (
                        <option key={source.id} value={source.id}>
                          {source.title} · v{source.version ?? 1}
                        </option>
                      ))}
                  </select>
                  <div className="people-actions">
                    <button
                      type="submit"
                      className="primary-button"
                      disabled={form.saving}
                    >
                      {form.saving
                        ? "Saving…"
                        : form.mode === "create"
                          ? "Save interaction"
                          : "Save changes"}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={onCancel}
                      disabled={form.saving}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </section>
            <section
              className="people-detail-section"
              aria-labelledby={`related-work-title-${person.id}`}
            >
              <div className="people-detail-heading">
                <div>
                  <span className="eyebrow">CANONICAL LINKS</span>
                  <h4 id={`related-work-title-${person.id}`}>Related work</h4>
                </div>
              </div>
              <p className="muted">
                Link this person to existing Library notes, projects, or quests.
              </p>
              {targetsError && (
                <div className="form-note" role="alert">
                  {targetsError}
                  <button
                    type="button"
                    className="text-button"
                    onClick={onRetryTargets}
                  >
                    Retry target list
                  </button>
                </div>
              )}
              <div className="people-link-form">
                <label htmlFor={`relationship-kind-${person.id}`}>
                  Link type
                </label>
                <select
                  id={`relationship-kind-${person.id}`}
                  value={detail.linkKind}
                  onChange={(event) =>
                    onLinkKindChange(
                      event.target.value as PersonDetail["linkKind"],
                    )
                  }
                >
                  <option value="library">Library</option>
                  <option value="project">Project</option>
                  <option value="quest">Quest</option>
                </select>
                <label htmlFor={`relationship-target-${person.id}`}>
                  Canonical target
                </label>
                <input
                  type="search"
                  value={targetQuery}
                  placeholder="Search targets by title"
                  onChange={(event) => {
                    const query = event.target.value;
                    setTargetQuery(query);
                    onTargetSearch(detail.linkKind, query);
                  }}
                  aria-label="Search canonical targets"
                />
                <select
                  id={`relationship-target-${person.id}`}
                  value={detail.linkTargetId}
                  onChange={(event) => onLinkTargetChange(event.target.value)}
                  disabled={options.length === 0 || detail.linking}
                >
                  <option value="">Choose a target</option>
                  {options.map((option) => (
                    <option
                      key={option.id}
                      value={option.id}
                      disabled={Boolean(option.unavailableReason)}
                    >
                      {option.title}
                      {option.unavailableReason
                        ? ` · ${option.unavailableReason}`
                        : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={onLink}
                  disabled={!detail.linkTargetId || detail.linking}
                >
                  {detail.linking ? "Linking…" : "Add canonical link"}
                </button>
              </div>
              {detail.linkError && (
                <p className="form-note" role="alert">
                  {detail.linkError}
                </p>
              )}
              {(["library", "projects", "quests"] as const).map((kind) => (
                <div className="relationship-group" key={kind}>
                  <h5>
                    {kind === "library"
                      ? "Library"
                      : kind[0].toUpperCase() + kind.slice(1)}
                  </h5>
                  {detail.relationships[kind].length === 0 ? (
                    <p className="form-note">No linked {kind}.</p>
                  ) : (
                    <ul>
                      {detail.relationships[kind].map((relationship) => (
                        <li key={relationship.id}>
                          <Link
                            href={relationshipHref(kind, relationship.targetId)}
                          >
                            {relationship.title}
                          </Link>
                          {detail.removingId === relationship.id ? (
                            <span className="relationship-remove-actions">
                              <button
                                type="button"
                                className="secondary-button"
                                ref={removeConfirmRef}
                                disabled={detail.removingBusy}
                                onClick={() => onRemoveConfirm(relationship)}
                              >
                                {detail.removingBusy
                                  ? "Removing…"
                                  : "Confirm remove"}
                              </button>
                              <button
                                type="button"
                                className="secondary-button"
                                onClick={onRemoveCancel}
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="text-button"
                              onClick={() => onRemoveRequest(relationship)}
                            >
                              Remove link
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </section>
          </div>
          <section
            className="people-timeline"
            aria-labelledby={`person-timeline-${person.id}`}
          >
            <div className="people-detail-heading">
              <div>
                <span className="eyebrow">HISTORY</span>
                <h4 id={`person-timeline-${person.id}`}>Timeline</h4>
              </div>
              <span className="form-note">
                Interactions and linked material
              </span>
            </div>
            <ol>
              {[
                ...detail.interactions.map((interaction) => ({
                  id: `interaction:${interaction.id}`,
                  date: interaction.occurredAt,
                  label: "Interaction",
                  text: interaction.summary,
                  href: interaction.sourceItemId
                    ? `/library/${interaction.sourceItemId}`
                    : undefined,
                })),
                ...Object.entries(detail.relationships).flatMap(
                  ([kind, rows]) =>
                    rows.map((row) => ({
                      id: `relationship:${row.id}`,
                      date: row.createdAt,
                      label:
                        kind === "library"
                          ? "Library link"
                          : kind === "projects"
                            ? "Project link"
                            : "Quest link",
                      text: row.title,
                      href: relationshipHref(
                        kind as "library" | "projects" | "quests",
                        row.targetId,
                      ),
                    })),
                ),
              ]
                .sort((left, right) => right.date.localeCompare(left.date))
                .slice(0, 20)
                .map((entry) => (
                  <li key={entry.id}>
                    <time dateTime={entry.date}>
                      {formatDateTime(entry.date)}
                    </time>
                    <strong>{entry.label}</strong>
                    {entry.href ? (
                      <Link href={entry.href}>{entry.text}</Link>
                    ) : (
                      <span>{entry.text}</span>
                    )}
                  </li>
                ))}
            </ol>
          </section>
        </>
      )}
    </section>
  );
}

function relationshipHref(kind: "library" | "projects" | "quests", id: string) {
  if (kind === "library") return `/library/${id}`;
  if (kind === "projects") return `/quests/projects/${id}`;
  return `/tasks/${id}`;
}

function dateAfterDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

const followUpViews = ["overdue", "today", "upcoming", "completed"] as const;
type FollowUpView = Exclude<FollowUpListView, "all">;
type FollowUpAction = "complete" | "snooze" | "reschedule";

// Kept temporarily for backwards-compatible review snapshots while the split
// panel owns the rendered workflow.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function LegacyFollowUpPanel() {
  const [view, setView] = useState<FollowUpView>("overdue");
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    view: FollowUpView;
    refresh: number;
    rows: FollowUpListRow[] | null;
  } | null>(null);
  const [counts, setCounts] = useState<Record<FollowUpView, number | null>>({
    overdue: null,
    today: null,
    upcoming: null,
    completed: null,
  });
  const [dates, setDates] = useState<Record<string, string>>({});
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const responses = await Promise.all(
          followUpViews.map(async (option) => {
            const response = await fetch(
              `/api/people/follow-ups?view=${option}&limit=50`,
              { cache: "no-store", signal: controller.signal },
            );
            if (!response.ok) throw new Error("Follow-ups unavailable.");
            const { followUps, total } = (await response.json()) as {
              followUps: FollowUpListRow[];
              total: number;
            };
            return [option, followUps, total] as const;
          }),
        );
        if (!controller.signal.aborted) {
          setCounts(
            Object.fromEntries(
              responses.map(([option, , total]) => [option, total]),
            ) as Record<FollowUpView, number>,
          );
          const followUps = responses.find(([option]) => option === view)?.[1];
          setResult({ view, refresh, rows: followUps ?? [] });
        }
      } catch {
        if (!controller.signal.aborted) {
          setCounts({
            overdue: null,
            today: null,
            upcoming: null,
            completed: null,
          });
          setResult({ view, refresh, rows: null });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [view, refresh]);

  const current =
    result?.view === view && result.refresh === refresh ? result : null;
  const rows = current?.rows ?? [];

  async function act(
    row: FollowUpListRow,
    action: FollowUpAction,
    overrideDate?: string,
  ) {
    if (pendingId) return;
    const date = overrideDate ?? dates[row.id];
    if (action !== "complete" && !date) {
      setMessage("Choose a date before changing this follow-up.");
      return;
    }
    setPendingId(row.id);
    setMessage(null);
    const opener = document.activeElement;
    try {
      const response = await fetch(
        `/api/people/${row.personId}/interactions/${row.id}/follow-up`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: createBrowserRequestId(),
            action,
            version: row.version,
            expectedFollowUpOn: row.followUpOn,
            expectedSnoozedUntil: row.followUpSnoozedUntil,
            ...(action === "snooze" ? { until: date } : {}),
            ...(action === "reschedule" ? { followUpOn: date } : {}),
          }),
        },
      );
      if (response.status === 409) {
        setMessage(
          "This follow-up changed elsewhere. Review the updated list.",
        );
      } else if (!response.ok) {
        const body = (await response.json()) as { error?: string };
        setMessage(body.error ?? "The follow-up could not be updated.");
      } else if (
        document.activeElement === opener ||
        document.activeElement === document.body
      ) {
        heading.current?.focus();
      }
    } catch {
      setMessage(
        "The update could not be confirmed. Check the refreshed list.",
      );
    } finally {
      setPendingId(null);
      setRefresh((value) => value + 1);
    }
  }

  return (
    <section
      className="people-review panel"
      aria-labelledby="next-action-title"
    >
      <span className="eyebrow">Next actions</span>
      <h3 id="next-action-title" ref={heading} tabIndex={-1}>
        Follow-ups
      </h3>
      <div
        className="people-follow-up-filters"
        role="group"
        aria-label="Follow-up view"
      >
        {followUpViews.map((option) => (
          <button
            key={option}
            type="button"
            className="secondary-button"
            aria-pressed={view === option}
            onClick={() => setView(option)}
          >
            {option[0].toUpperCase() + option.slice(1)}
            {counts[option] === null ? "" : ` (${counts[option]})`}
          </button>
        ))}
      </div>
      {!current && (
        <p className="form-note" role="status">
          Loading follow-ups…
        </p>
      )}
      {current?.rows === null && (
        <div className="editor-callout editor-conflict" role="alert">
          <p>Follow-ups are unavailable in this workspace.</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setRefresh((value) => value + 1)}
          >
            Retry
          </button>
        </div>
      )}
      {current?.rows?.length === 0 && (
        <p className="empty-note">No follow-ups in this view.</p>
      )}
      {rows.map((row) => (
        <article className="interaction-card" key={row.id}>
          <Link
            href={`/library?view=people&person=${encodeURIComponent(row.personId)}#person-${row.personId}`}
          >
            <strong>{row.personDisplayName}</strong>
          </Link>
          {row.bucket === "completed" ? (
            <p className="form-note">
              Completed{" "}
              <time dateTime={row.followUpCompletedAt ?? undefined}>
                {row.followUpCompletedAt
                  ? formatDateTime(row.followUpCompletedAt)
                  : ""}
              </time>
            </p>
          ) : (
            <>
              <p className="form-note">
                Due <time dateTime={row.followUpOn}>{row.followUpOn}</time>
                {row.followUpStatus === "snoozed" &&
                  row.followUpSnoozedUntil &&
                  ` · Snoozed until ${row.followUpSnoozedUntil}`}
              </p>
              <label className="form-note" htmlFor={`follow-up-date-${row.id}`}>
                Snooze or reschedule date
              </label>
              <input
                id={`follow-up-date-${row.id}`}
                type="date"
                disabled={pendingId === row.id}
                value={dates[row.id] ?? ""}
                onChange={(event) =>
                  setDates((currentDates) => ({
                    ...currentDates,
                    [row.id]: event.target.value,
                  }))
                }
              />
              <div className="people-actions">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={pendingId !== null}
                  onClick={() => void act(row, "complete")}
                >
                  Complete
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={pendingId !== null}
                  onClick={() => void act(row, "snooze")}
                >
                  Snooze
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={pendingId !== null}
                  onClick={() => void act(row, "reschedule")}
                >
                  Reschedule
                </button>
                <button
                  type="button"
                  className="link-button"
                  disabled={pendingId !== null}
                  onClick={() => void act(row, "reschedule", dateAfterDays(7))}
                >
                  In 1 week
                </button>
              </div>
            </>
          )}
        </article>
      ))}
      {message && (
        <p className="form-note" role="status" aria-live="polite">
          {message}
        </p>
      )}
    </section>
  );
}

export function PeopleView({ initialPersonId }: { initialPersonId?: string }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [peopleQuery, setPeopleQuery] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [expandedPersonId, setExpandedPersonId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, PersonDetail>>({});
  const [sources, setSources] = useState<TargetOption[]>([]);
  const [targets, setTargets] = useState<
    Record<"library" | "project" | "quest", TargetOption[]>
  >({ library: [], project: [], quest: [] });
  const [targetsLoaded, setTargetsLoaded] = useState(false);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const targetLoadSequence = useRef(0);
  const detailLoadSequence = useRef<Record<string, number>>({});
  const interactionOpeners = useRef<Record<string, HTMLButtonElement | null>>(
    {},
  );
  const focusedInitialPerson = useRef<string | null>(null);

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

  const updateDetail = useCallback(
    (personId: string, update: (current: PersonDetail) => PersonDetail) => {
      setDetails((current) => {
        const previous = current[personId] ?? emptyPersonDetail();
        return { ...current, [personId]: update(previous) };
      });
    },
    [],
  );

  const fetchTargetOptions = useCallback(
    async (
      kind: "library" | "project" | "quest",
      query = "",
      ids: string[] = [],
    ) => {
      const params = new URLSearchParams({ kind, limit: "30" });
      if (query.trim()) params.set("q", query.trim());
      if (ids.length) params.set("ids", ids.join(","));
      const response = await fetch(`/api/people/targets?${params}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Canonical targets unavailable.");
      return ((await response.json()) as { targets: TargetOption[] }).targets;
    },
    [],
  );

  const loadTargets = useCallback(async () => {
    const sequence = ++targetLoadSequence.current;
    try {
      const [library, project, quest] = await Promise.all([
        fetchTargetOptions("library"),
        fetchTargetOptions("project"),
        fetchTargetOptions("quest"),
      ]);
      if (sequence !== targetLoadSequence.current) return;
      setSources(library);
      setTargets({ library, project, quest });
      setTargetsLoaded(true);
      setTargetsError(null);
    } catch {
      if (sequence !== targetLoadSequence.current) return;
      setTargetsError("Canonical targets could not be loaded.");
    }
  }, [fetchTargetOptions]);

  const searchTargets = useCallback(
    async (kind: "library" | "project" | "quest", query: string) => {
      const sequence = ++targetLoadSequence.current;
      try {
        const results = await fetchTargetOptions(kind, query);
        if (sequence !== targetLoadSequence.current) return;
        setTargets((current) => ({ ...current, [kind]: results }));
        if (kind === "library") setSources(results);
        setTargetsError(null);
      } catch {
        if (sequence === targetLoadSequence.current)
          setTargetsError("Canonical targets could not be loaded.");
      }
    },
    [fetchTargetOptions],
  );

  const hydrateTargetIds = useCallback(
    async (kind: "library" | "project" | "quest", ids: string[]) => {
      const uniqueIds = [...new Set(ids.filter(Boolean))];
      if (!uniqueIds.length) return;
      try {
        const results = await fetchTargetOptions(kind, "", uniqueIds);
        setTargets((current) => ({
          ...current,
          [kind]: [
            ...results,
            ...current[kind].filter(
              (option) => !results.some((result) => result.id === option.id),
            ),
          ],
        }));
        if (kind === "library")
          setSources((current) => [
            ...results,
            ...current.filter(
              (option) => !results.some((result) => result.id === option.id),
            ),
          ]);
      } catch {
        // A deleted or archived target remains represented by the relationship.
      }
    },
    [fetchTargetOptions],
  );

  const loadPersonDetails = useCallback(
    async (personId: string) => {
      const sequence = (detailLoadSequence.current[personId] ?? 0) + 1;
      detailLoadSequence.current[personId] = sequence;
      updateDetail(personId, (current) => ({
        ...current,
        loading: true,
        error: null,
      }));
      try {
        const [interactionsResponse, relationshipsResponse] = await Promise.all(
          [
            fetch(`/api/people/${personId}/interactions`, {
              cache: "no-store",
            }),
            fetch(`/api/people/${personId}/relationships`, {
              cache: "no-store",
            }),
          ],
        );
        if (!interactionsResponse.ok || !relationshipsResponse.ok)
          throw new Error("Details unavailable.");
        const interactionsBody = (await interactionsResponse.json()) as {
          interactions: Interaction[];
        };
        const relationshipsBody = (await relationshipsResponse.json()) as {
          relationships: RelationshipGroups;
        };
        if (detailLoadSequence.current[personId] !== sequence) return;
        updateDetail(personId, (current) => ({
          ...current,
          loading: false,
          error: null,
          interactions: interactionsBody.interactions,
          relationships: relationshipsBody.relationships,
        }));
        void hydrateTargetIds(
          "library",
          interactionsBody.interactions
            .map((item) => item.sourceItemId)
            .filter((id): id is string => Boolean(id)),
        );
        void Promise.all(
          (
            Object.entries(relationshipsBody.relationships) as Array<
              ["library" | "projects" | "quests", RelatedWork[]]
            >
          ).map(([kind, rows]) =>
            hydrateTargetIds(
              kind === "projects"
                ? "project"
                : kind === "quests"
                  ? "quest"
                  : "library",
              rows.map((row) => row.targetId),
            ),
          ),
        );
        if (!targetsLoaded) void loadTargets();
      } catch {
        if (detailLoadSequence.current[personId] !== sequence) return;
        updateDetail(personId, (current) => ({
          ...current,
          loading: false,
          error: "Interactions and related work could not be loaded.",
        }));
      }
    },
    [hydrateTargetIds, loadTargets, targetsLoaded, updateDetail],
  );

  const toggleDetails = (personId: string) => {
    if (expandedPersonId === personId) {
      setExpandedPersonId(null);
      return;
    }
    setExpandedPersonId(personId);
    const detail = details[personId];
    if (!detail || detail.error) void loadPersonDetails(personId);
    if (!targetsLoaded && !targetsError) void loadTargets();
  };

  useEffect(() => {
    if (
      !initialPersonId ||
      loading ||
      focusedInitialPerson.current === initialPersonId ||
      !people.some((person) => person.id === initialPersonId)
    )
      return;
    const personId = initialPersonId;
    const frame = window.requestAnimationFrame(() => {
      focusedInitialPerson.current = personId;
      setExpandedPersonId(personId);
      document.getElementById(`person-${personId}`)?.focus();
      if (!details[personId] || details[personId].error)
        void loadPersonDetails(personId);
      if (!targetsLoaded && !targetsError) void loadTargets();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    details,
    initialPersonId,
    loadPersonDetails,
    loadTargets,
    loading,
    people,
    targetsError,
    targetsLoaded,
  ]);

  const startInteraction = (personId: string, interaction?: Interaction) => {
    updateDetail(personId, (current) => ({
      ...current,
      form: {
        mode: interaction ? "edit" : "create",
        ...(interaction ? {} : { requestId: createBrowserRequestId() }),
        ...(interaction
          ? { interactionId: interaction.id, version: interaction.version }
          : {}),
        draft: interaction
          ? interactionDraftFor(interaction)
          : blankInteractionDraft(),
        error: null,
        conflict: null,
        saving: false,
      },
    }));
  };

  const cancelInteraction = (personId: string) => {
    updateDetail(personId, (current) => ({ ...current, form: null }));
    interactionOpeners.current[personId]?.focus();
  };

  const changeInteractionDraft = <K extends keyof InteractionDraft>(
    personId: string,
    field: K,
    value: InteractionDraft[K],
  ) =>
    updateDetail(personId, (current) =>
      current.form
        ? {
            ...current,
            form: {
              ...current.form,
              draft: { ...current.form.draft, [field]: value },
              error: null,
            },
          }
        : current,
    );

  const saveInteraction = async (personId: string) => {
    const form = details[personId]?.form;
    if (!form) return;
    if (
      !form.draft.occurredAt ||
      !form.draft.channel.trim() ||
      !form.draft.summary.trim()
    ) {
      updateDetail(personId, (current) =>
        current.form
          ? {
              ...current,
              form: {
                ...current.form,
                error: "Date, channel, and summary are required.",
              },
            }
          : current,
      );
      return;
    }
    const sourceItemId = form.draft.sourceItemId || null;
    const sourceItemVersion = sourceItemId
      ? form.draft.sourceItemVersion
      : null;
    if (
      sourceItemId &&
      (typeof sourceItemVersion !== "number" ||
        !Number.isSafeInteger(sourceItemVersion) ||
        sourceItemVersion < 1)
    ) {
      updateDetail(personId, (current) =>
        current.form
          ? {
              ...current,
              form: {
                ...current.form,
                error:
                  "The selected source is unavailable. Choose it again before saving.",
              },
            }
          : current,
      );
      return;
    }
    updateDetail(personId, (current) =>
      current.form
        ? { ...current, form: { ...current.form, saving: true, error: null } }
        : current,
    );
    const payload: Record<string, unknown> = {
      occurredAt: isoDateTime(form.draft.occurredAt),
      summary: form.draft.summary,
      channel: form.draft.channel,
      sourceItemId,
      sourceItemVersion,
    };
    if (form.mode === "create") {
      payload.requestId = form.requestId ?? createBrowserRequestId();
      payload.followUpOn = form.draft.followUpOn || null;
    } else payload.version = form.version;
    let response: Response;
    let body: { error?: string; interaction?: Interaction } = {};
    try {
      response = await fetch(
        form.mode === "create"
          ? `/api/people/${personId}/interactions`
          : `/api/people/${personId}/interactions/${form.interactionId}`,
        {
          method: form.mode === "create" ? "POST" : "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      body = (await response.json().catch(() => ({}))) as {
        error?: string;
        interaction?: Interaction;
      };
    } catch {
      updateDetail(personId, (current) =>
        current.form
          ? {
              ...current,
              form: {
                ...current.form,
                saving: false,
                error:
                  "The interaction could not be confirmed. Try saving again.",
              },
            }
          : current,
      );
      return;
    }
    if (response.status === 409 && body.error === "source_stale")
      void loadTargets();
    let latestConflict = body.interaction;
    if (
      response.status === 409 &&
      !latestConflict &&
      form.mode === "edit" &&
      form.interactionId
    ) {
      try {
        const latestResponse = await fetch(
          `/api/people/${personId}/interactions/${form.interactionId}`,
          { cache: "no-store" },
        );
        if (latestResponse.ok) {
          const latestBody = (await latestResponse.json()) as {
            interaction?: Interaction;
          };
          latestConflict = latestBody.interaction;
        }
      } catch {
        // Keep the draft visible even when the latest read also fails.
      }
    }
    if (!response.ok) {
      updateDetail(personId, (current) =>
        current.form
          ? {
              ...current,
              form: {
                ...current.form,
                saving: false,
                error:
                  response.status === 409
                    ? latestConflict
                      ? "This interaction changed elsewhere. Your draft is preserved."
                      : "This interaction changed elsewhere. Your draft is preserved, but the latest record could not be loaded."
                    : safeMutationError(
                        response.status,
                        body.error,
                        "The interaction could not be saved. Try again.",
                      ),
                conflict:
                  response.status === 409 ? (latestConflict ?? null) : null,
              },
            }
          : current,
      );
      return;
    }
    updateDetail(personId, (current) => ({ ...current, form: null }));
    await loadPersonDetails(personId);
  };

  const applyFollowUpAction = async (
    personId: string,
    interaction: Interaction,
    action: PersonFollowUpAction,
    date?: string,
  ) => {
    if (action !== "complete" && !date) {
      updateDetail(personId, (current) => ({
        ...current,
        status: "Choose a date before changing this follow-up.",
      }));
      return;
    }
    updateDetail(personId, (current) => ({
      ...current,
      followUpPendingId: interaction.id,
      status: null,
    }));
    try {
      const response = await fetch(
        `/api/people/${personId}/interactions/${interaction.id}/follow-up`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: createBrowserRequestId(),
            action,
            version: interaction.version,
            expectedFollowUpOn: interaction.followUpOn,
            expectedSnoozedUntil: interaction.followUpSnoozedUntil,
            ...(action === "snooze" ? { until: date } : {}),
            ...(action === "reschedule" ? { followUpOn: date } : {}),
          }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        updateDetail(personId, (current) => ({
          ...current,
          followUpPendingId: null,
          status:
            response.status === 409
              ? "This follow-up changed elsewhere. Reloaded the latest state."
              : (body.error ?? "The follow-up could not be updated."),
        }));
        await loadPersonDetails(personId);
        return;
      }
      const label =
        action === "complete"
          ? "Follow-up completed."
          : action === "snooze"
            ? "Follow-up snoozed."
            : "Follow-up rescheduled.";
      updateDetail(personId, (current) => ({
        ...current,
        followUpPendingId: null,
        status: label,
      }));
      await loadPersonDetails(personId);
    } catch {
      updateDetail(personId, (current) => ({
        ...current,
        followUpPendingId: null,
        status: "The follow-up could not be confirmed. Try again.",
      }));
    }
  };

  const loadLatestInteraction = (personId: string) =>
    updateDetail(personId, (current) => {
      const conflict = current.form?.conflict;
      return current.form && conflict
        ? {
            ...current,
            form: {
              ...current.form,
              version: conflict.version,
              draft: interactionDraftFor(conflict),
              conflict: null,
              error: null,
            },
          }
        : current;
    });

  const retryInteractionDraft = (personId: string) =>
    updateDetail(personId, (current) =>
      current.form?.conflict
        ? {
            ...current,
            form: {
              ...current.form,
              version: current.form.conflict.version,
              conflict: null,
              error: "Draft is ready to retry against the latest version.",
            },
          }
        : current,
    );

  const linkRelationship = async (personId: string) => {
    const detail = details[personId];
    if (!detail?.linkTargetId) return;
    const request =
      detail.linkRequest &&
      detail.linkRequest.targetKind === detail.linkKind &&
      detail.linkRequest.targetId === detail.linkTargetId
        ? detail.linkRequest
        : {
            requestId: createBrowserRequestId(),
            targetKind: detail.linkKind,
            targetId: detail.linkTargetId,
          };
    updateDetail(personId, (current) => ({
      ...current,
      linking: true,
      linkError: null,
      status: null,
      linkRequest: request,
    }));
    let response: Response;
    let body: { error?: string } = {};
    try {
      response = await fetch(`/api/people/${personId}/relationships`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId: request.requestId,
          targetKind: request.targetKind,
          targetId: request.targetId,
        }),
      });
      body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
    } catch {
      updateDetail(personId, (current) => ({
        ...current,
        linking: false,
        linkError: "The canonical link could not be confirmed. Try again.",
      }));
      return;
    }
    if (!response.ok) {
      updateDetail(personId, (current) => ({
        ...current,
        linking: false,
        linkError: safeMutationError(
          response.status,
          body.error,
          "The canonical link could not be added. Try again.",
        ),
      }));
      return;
    }
    updateDetail(personId, (current) => ({
      ...current,
      linking: false,
      linkTargetId: "",
      linkRequest: null,
    }));
    await loadPersonDetails(personId);
  };

  const removeRelationship = async (
    personId: string,
    relationship: RelatedWork,
  ) => {
    const detail = details[personId];
    if (!detail) return;
    const request =
      detail.removalRequest &&
      detail.removalRequest.relationshipId === relationship.id &&
      detail.removalRequest.version === relationship.version
        ? detail.removalRequest
        : {
            requestId: createBrowserRequestId(),
            relationshipId: relationship.id,
            version: relationship.version,
          };
    updateDetail(personId, (current) => ({
      ...current,
      removingId: relationship.id,
      removingBusy: true,
      linkError: null,
      status: null,
      removalRequest: request,
    }));
    let response: Response;
    let body: { error?: string } = {};
    try {
      response = await fetch(
        `/api/people/${personId}/relationships/${relationship.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: request.requestId,
            version: request.version,
          }),
        },
      );
      body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
    } catch {
      updateDetail(personId, (current) => ({
        ...current,
        removingId: relationship.id,
        removingBusy: false,
        linkError: "The canonical link could not be confirmed. Try again.",
      }));
      return;
    }
    if (!response.ok) {
      const retryable = response.status >= 500;
      updateDetail(personId, (current) => ({
        ...current,
        removingId: retryable ? relationship.id : null,
        removingBusy: false,
        removalRequest: retryable ? request : null,
        linkError: safeMutationError(
          response.status,
          body.error,
          "The canonical link could not be removed. Try again.",
        ),
      }));
      return;
    }
    await loadPersonDetails(personId);
    updateDetail(personId, (current) => ({
      ...current,
      removingId: null,
      removingBusy: false,
      removalRequest: null,
      status: "Canonical link removed.",
    }));
  };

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
        <div className="people-intro-actions">
          <Link className="secondary-button" href="#next-action-title">
            Follow-ups
          </Link>
          <button
            className="primary-button"
            type="button"
            onClick={beginCreate}
          >
            Add person
          </button>
        </div>
      </div>
      <FollowUpPanel />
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
          <label className="people-search">
            <span>Search people</span>
            <input
              type="search"
              value={peopleQuery}
              onChange={(event) => setPeopleQuery(event.target.value)}
              placeholder="Name, organization, or alias"
            />
          </label>
          {people
            .filter((person) => {
              const needle = peopleQuery.trim().toLocaleLowerCase();
              if (!needle) return true;
              return [
                person.displayName,
                person.organization,
                person.notes,
                ...person.aliases.map((alias) => alias.alias),
              ]
                .filter(Boolean)
                .some((value) => value!.toLocaleLowerCase().includes(needle));
            })
            .map((person) => {
              const matchedAlias = peopleQuery.trim()
                ? person.aliases.find((alias) =>
                    alias.alias
                      .toLocaleLowerCase()
                      .includes(peopleQuery.trim().toLocaleLowerCase()),
                  )?.alias
                : undefined;
              return (
                <article
                  className="people-card panel"
                  id={`person-${person.id}`}
                  key={person.id}
                  tabIndex={-1}
                >
                  <div className="people-card-heading">
                    <div>
                      <span className="eyebrow">PERSON</span>
                      <h3>{person.displayName}</h3>
                    </div>
                    {person.organization && (
                      <span className="item-project">
                        {person.organization}
                      </span>
                    )}
                  </div>
                  {matchedAlias && (
                    <p className="people-search-match" role="status">
                      Matched alias: <strong>{matchedAlias}</strong>
                    </p>
                  )}
                  {person.aliases.length > 0 && (
                    <p>
                      <strong>Also known as:</strong>{" "}
                      {person.aliases.map((alias) => alias.alias).join(", ")}
                    </p>
                  )}
                  <p className="people-private-context">
                    <strong>Private notes</strong>
                    <span>Not shared unless selected for an agent.</span>
                    {person.notes || "None"}
                  </p>
                  {person.nextFollowUpOn && (
                    <p className="form-note">
                      <strong>Next follow-up:</strong>{" "}
                      <time dateTime={person.nextFollowUpOn}>
                        {person.nextFollowUpOn}
                      </time>
                    </p>
                  )}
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
                  <button
                    type="button"
                    className="people-disclosure"
                    aria-expanded={expandedPersonId === person.id}
                    aria-controls={`person-detail-${person.id}`}
                    onClick={() => toggleDetails(person.id)}
                  >
                    {expandedPersonId === person.id
                      ? "Hide interactions and related work"
                      : "Interactions and related work"}
                  </button>
                  {editor?.mode === "edit" && editor.personId === person.id && (
                    <span className="form-note" role="status">
                      Editing version {person.version}
                    </span>
                  )}
                  {expandedPersonId === person.id && (
                    <PersonDetailPanel
                      person={person}
                      detail={details[person.id] ?? emptyPersonDetail()}
                      sources={sources}
                      targets={targets}
                      targetsError={targetsError}
                      onStartCreate={(opener) => {
                        interactionOpeners.current[person.id] = opener;
                        startInteraction(person.id);
                      }}
                      onCancel={() => cancelInteraction(person.id)}
                      onStartEdit={(interaction, opener) => {
                        interactionOpeners.current[person.id] = opener;
                        startInteraction(person.id, interaction);
                      }}
                      onDraftChange={(field, value) =>
                        changeInteractionDraft(person.id, field, value)
                      }
                      onSave={() => void saveInteraction(person.id)}
                      onFollowUpAction={(interaction, action, date) =>
                        void applyFollowUpAction(
                          person.id,
                          interaction,
                          action,
                          date,
                        )
                      }
                      onLoadLatest={() => loadLatestInteraction(person.id)}
                      onRetryDraft={() => retryInteractionDraft(person.id)}
                      onLinkKindChange={(kind) =>
                        updateDetail(person.id, (current) => ({
                          ...current,
                          linkKind: kind,
                          linkTargetId: "",
                          linkRequest: null,
                        }))
                      }
                      onLinkTargetChange={(targetId) =>
                        updateDetail(person.id, (current) => ({
                          ...current,
                          linkTargetId: targetId,
                          linkRequest: null,
                        }))
                      }
                      onTargetSearch={(kind, query) =>
                        void searchTargets(kind, query)
                      }
                      onLink={() => void linkRelationship(person.id)}
                      onRetryTargets={() => void loadTargets()}
                      onRemoveRequest={(relationship) =>
                        updateDetail(person.id, (current) => ({
                          ...current,
                          removingId: relationship.id,
                          removingBusy: false,
                          removalRequest: null,
                          linkError: null,
                          status: null,
                        }))
                      }
                      onRemoveCancel={() =>
                        updateDetail(person.id, (current) => ({
                          ...current,
                          removingId: null,
                          removingBusy: false,
                          removalRequest: null,
                        }))
                      }
                      onRemoveConfirm={(relationship) =>
                        void removeRelationship(person.id, relationship)
                      }
                    />
                  )}
                </article>
              );
            })}
          {peopleQuery.trim() &&
            !people.some((person) => {
              const needle = peopleQuery.trim().toLocaleLowerCase();
              return [
                person.displayName,
                person.organization,
                person.notes,
                ...person.aliases.map((alias) => alias.alias),
              ]
                .filter(Boolean)
                .some((value) => value!.toLocaleLowerCase().includes(needle));
            }) && (
              <p className="form-note" role="status">
                No people match “{peopleQuery}”.
              </p>
            )}
        </div>
      )}
    </section>
  );
}
