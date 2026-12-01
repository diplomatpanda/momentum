"use client";

import { searchExcerpt } from "../lib/search-excerpt";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { requestId } from "./camp";

type Suggestion = {
  id: string;
  runId: string;
  itemVersion: number;
  status: string;
  error: string | null;
  projectCandidates: { id: string; name: string; state: string }[];
  model: string | null;
  generatedAt: string | null;
  version: number;
  structured: {
    summary: string;
    tags: { label: string; reason: string }[];
    projects: { projectId: string; reason: string }[];
  } | null;
};
type PanelData = {
  rejected?: string[];
  item: {
    id: string;
    title: string;
    body: string;
    bodyTruncated: boolean;
    note: string | null;
    noteTruncated: boolean;
    version: number;
    status: string;
    kind: string;
    originalUrl: string | null;
    tags?: string[];
  };
  preview: {
    status: string;
    sourceUrl: string;
    finalUrl: string | null;
    title: string | null;
    excerpt: string | null;
    contentSha256: string | null;
  } | null;
  candidates: { id: string; name: string; state: string }[];
  agents: {
    id: string;
    name: string;
    role: string;
    instructions: string;
    specialties: string[];
    version: number;
    capabilityIds: string[];
  }[];
  harness: {
    id: string;
    name: string;
    available: boolean;
    model: string;
    reason?: string;
  };
  workerAvailable: boolean;
  suggestions: Suggestion[];
};

export function LibrarySuggestionPanel({ itemId }: { itemId: string }) {
  const [data, setData] = useState<PanelData | null>(null);
  const [agentId, setAgentId] = useState("");
  const [loading, setLoading] = useState(true);
  const [requesting, setRequesting] = useState(false);
  const [acting, setActing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [previewConfirmed, setPreviewConfirmed] = useState(false);
  const [includeNote, setIncludeNote] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/library/${itemId}/suggestion`, {
        cache: "no-store",
      });
      const payload = await response.json();
      if (!response.ok)
        throw new Error(payload.error ?? "Suggestions could not be loaded.");
      const updated = payload as PanelData;
      setData(updated);
      setAgentId((current) =>
        updated.agents.some(({ id }) => id === current)
          ? current
          : (updated.agents[0]?.id ?? ""),
      );
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Suggestions could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [itemId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const latest = data?.suggestions[0];
  const chosenAgent = data?.agents.find(({ id }) => id === agentId);

  useEffect(() => {
    if (!latest || !["queued", "running"].includes(latest.status)) return;
    const timer = window.setInterval(() => {
      void load();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [latest, load]);

  async function requestSuggestion() {
    if (!data || !chosenAgent || !confirmed) return;
    setRequesting(true);
    setError(null);
    try {
      const response = await fetch(`/api/library/${itemId}/suggestion`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId: requestId(),
          confirmed: true,
          includeNote,
          itemVersion: data.item.version,
          agentId,
          agentVersion: chosenAgent.version,
          previewSelection:
            previewConfirmed &&
            data.preview?.status === "ready" &&
            data.preview.contentSha256
              ? [
                  {
                    itemVersion: data.item.version,
                    checksum: data.preview.contentSha256,
                  },
                ]
              : undefined,
          candidateSnapshot: data.candidates,
        }),
      });
      const payload = await response.json();
      if (!response.ok)
        throw new Error(payload.error ?? "Suggestion could not be queued.");
      setConfirmed(false);
      setPreviewConfirmed(false);
      setIncludeNote(false);
      await load();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Suggestion could not be queued.",
      );
    } finally {
      setRequesting(false);
    }
  }

  const [reason, setReason] = useState("");
  async function decide(
    action: "apply" | "dismiss" | "cancel" | "reject-option" | "undo",
    optionKey?: string,
  ) {
    if (!data || !latest) return;
    setActing(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/library/${itemId}/suggestion/${latest.id}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestId: requestId(),
            action,
            itemVersion: data.item.version,
            suggestionVersion: latest.version,
            confirmed,
            selectedTags,
            selectedProjectIds: selectedProjects,
            optionKey,
            reason,
          }),
        },
      );
      const payload = await response.json();
      if (!response.ok)
        throw new Error(
          payload.error ?? "The suggestion decision could not be saved.",
        );
      if (action === "apply" || action === "undo") router.refresh();
      setSelectedTags([]);
      setSelectedProjects([]);
      setConfirmed(false);
      setPreviewConfirmed(false);
      await load();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The suggestion decision could not be saved.",
      );
    } finally {
      setActing(false);
    }
  }

  if (loading && !data)
    return (
      <section aria-label="Library suggestions">
        <p>Checking enrichment readiness…</p>
      </section>
    );
  if (error && !data)
    return (
      <section aria-label="Library suggestions">
        <p role="alert">{error}</p>
        <button type="button" onClick={() => void load()}>
          Retry
        </button>
      </section>
    );
  if (!data) return null;
  const ready =
    data.harness.available && data.workerAvailable && Boolean(chosenAgent);

  return (
    <section
      id="suggestions"
      aria-labelledby={`suggestion-title-${itemId}`}
      className="panel library-preview library-suggestion-panel"
    >
      <div>
        <h2 id={`suggestion-title-${itemId}`}>Tag and project suggestions</h2>
      </div>
      {latest?.status === "completed" && latest.structured ? (
        <article aria-label="Generated suggestion">
          <p className="status">Completed · awaiting your review</p>
          {latest.model && <p className="muted">{latest.model}</p>}
          {latest.generatedAt && (
            <time className="muted" dateTime={latest.generatedAt}>
              {new Date(latest.generatedAt).toLocaleString()}
            </time>
          )}
          <p className="suggestion-body">{latest.structured.summary}</p>
          <fieldset>
            <legend>Suggested tags</legend>
            <p>Current tags · {data.item.tags?.join(", ") || "None"}</p>
            <label>
              Rejection reason (optional)
              <input
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {latest.structured.tags
              .filter((t) => !data.rejected?.includes("tag:" + t.label))
              .map((tag) => (
                <div key={tag.label}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selectedTags.includes(tag.label)}
                      onChange={(event) => {
                        setConfirmed(false);
                        setSelectedTags((current) =>
                          event.target.checked
                            ? [...current, tag.label]
                            : current.filter((value) => value !== tag.label),
                        );
                      }}
                      disabled={acting}
                    />{" "}
                    {tag.label}{" "}
                    {data.item.tags?.includes(tag.label) && "(already present)"}
                    <small> — {tag.reason}</small>
                  </label>
                  <button
                    type="button"
                    disabled={acting}
                    onClick={() =>
                      void decide("reject-option", "tag:" + tag.label)
                    }
                  >
                    Reject {tag.label}
                  </button>
                </div>
              ))}
          </fieldset>
          <fieldset>
            <legend>Suggested project connections</legend>
            {latest.structured.projects
              .filter((p) => !data.rejected?.includes("project:" + p.projectId))
              .map((project) => {
                const candidate = latest.projectCandidates.find(
                  (entry) => entry.id === project.projectId,
                );
                return (
                  <div key={project.projectId}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selectedProjects.includes(project.projectId)}
                        onChange={(event) => {
                          setConfirmed(false);
                          setSelectedProjects((current) =>
                            event.target.checked
                              ? [...current, project.projectId]
                              : current.filter(
                                  (value) => value !== project.projectId,
                                ),
                          );
                        }}
                        disabled={acting}
                      />{" "}
                      {candidate?.name ?? project.projectId}
                      <small> — {project.reason}</small>
                    </label>
                    {data.item.body && (
                      <blockquote aria-label="Saved source excerpt">
                        {searchExcerpt(data.item.body, candidate?.name ?? "") ??
                          data.item.body.slice(0, 220)}
                      </blockquote>
                    )}
                    <button
                      type="button"
                      disabled={acting}
                      onClick={() =>
                        void decide(
                          "reject-option",
                          "project:" + project.projectId,
                        )
                      }
                    >
                      Reject {candidate?.name ?? "project"}
                    </button>
                  </div>
                );
              })}
          </fieldset>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              disabled={acting}
            />{" "}
            {selectedTags.length + selectedProjects.length > 0 && (
              <span>
                Batch preview ·{" "}
                {[
                  ...selectedTags,
                  ...selectedProjects.map(
                    (id) =>
                      latest.projectCandidates.find((p) => p.id === id)?.name ??
                      id,
                  ),
                ].join(", ")}
                .{" "}
              </span>
            )}
            I reviewed this exact suggestion and want to apply the selected
            changes.
          </label>
          <div>
            <button
              type="button"
              onClick={() => void decide("apply")}
              className="secondary-button"
              disabled={
                !confirmed ||
                acting ||
                latest.itemVersion !== data.item.version ||
                (selectedTags.length === 0 && selectedProjects.length === 0)
              }
            >
              Apply selected
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void decide("dismiss")}
              disabled={acting}
            >
              Dismiss
            </button>
          </div>
          {latest.itemVersion !== data.item.version && (
            <p role="status">
              The item changed. Dismiss this draft to request another.
            </p>
          )}
        </article>
      ) : latest && ["queued", "running"].includes(latest.status) ? (
        <div>
          <p role="status">
            {latest.status === "queued" ? "Queued" : "Running"} with{" "}
            {latest.model ?? "DeepSeek V4.1 Flash"}…
          </p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void decide("cancel")}
            disabled={acting}
          >
            Cancel suggestion
          </button>
        </div>
      ) : (
        <details>
          <summary>Suggest tags and projects</summary>
          {latest?.error && <p role="status">{latest.error}</p>}
          {!ready && (
            <p role="status">
              OpenCode Go or a Library-enabled companion is unavailable. Nothing
              was queued.
            </p>
          )}
          {data.agents.length > 0 && (
            <label>
              Companion
              <select
                value={agentId}
                onChange={(event) => {
                  setAgentId(event.target.value);
                  setConfirmed(false);
                }}
                disabled={!ready || requesting}
              >
                {data.agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name} · {agent.role}
                  </option>
                ))}
              </select>
            </label>
          )}
          {data.candidates.length > 0 && (
            <details>
              <summary>
                Eligible project candidates ({data.candidates.length}, maximum
                25)
              </summary>
              <ul>
                {data.candidates.map((candidate) => (
                  <li key={candidate.id}>{candidate.name}</li>
                ))}
              </ul>
            </details>
          )}
          <p>
            OpenCode Go receives the saved title and the content shown below.
          </p>
          <p className="suggestion-body">{data.item.title}</p>
          <p className="suggestion-body">{data.item.body}</p>
          {data.item.bodyTruncated && (
            <p>Only the excerpt above will be sent.</p>
          )}
          {chosenAgent && (
            <details>
              <summary>Companion instructions</summary>
              <p className="suggestion-body">{chosenAgent.instructions}</p>
              <p>{chosenAgent.specialties?.join(", ")}</p>
            </details>
          )}
          {data.item.note && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={includeNote}
                  onChange={(event) => {
                    setIncludeNote(event.target.checked);
                    setConfirmed(false);
                  }}
                />
                Include saved note
              </label>
              {includeNote && (
                <p className="suggestion-body">{data.item.note}</p>
              )}
              {includeNote && data.item.noteTruncated && (
                <p>Only the note excerpt above will be sent.</p>
              )}
            </>
          )}
          {data.preview?.status === "ready" && (
            <label>
              <input
                type="checkbox"
                checked={previewConfirmed}
                onChange={(event) => {
                  setPreviewConfirmed(event.target.checked);
                  setConfirmed(false);
                }}
                disabled={requesting}
              />{" "}
              Include saved source preview
            </label>
          )}
          {previewConfirmed && data.preview?.status === "ready" && (
            <div className="suggestion-body">
              <p>{data.preview.finalUrl}</p>
              <p>{data.preview.title}</p>
              <p>{data.preview.excerpt}</p>
            </div>
          )}
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              disabled={requesting}
            />{" "}
            Send this context to OpenCode Go for suggestions
          </label>
          <button
            type="button"
            onClick={() => void requestSuggestion()}
            className="secondary-button"
            disabled={!ready || requesting || !confirmed}
          >
            {requesting ? "Queueing…" : "Request suggestions"}
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={loading || requesting}
            onClick={() => {
              setConfirmed(false);
              setPreviewConfirmed(false);
              setIncludeNote(false);
              void load();
            }}
          >
            Refresh context
          </button>
        </details>
      )}
      {latest?.status === "applied" && (
        <button
          type="button"
          disabled={acting}
          onClick={() => void decide("undo")}
        >
          Undo applied batch
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
