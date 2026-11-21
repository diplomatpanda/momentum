"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LibraryDestinations,
  LibraryReference,
  WorkspaceLibrary,
} from "../lib/workspace-library";
import {
  field,
  useWorkspaceWrite,
  WorkspaceForm,
  workspaceWrite,
} from "./workspace-form";

const linksEndpoint = "/api/workspace-links";

type ProjectOption = { id: string; title: string };

function ReferenceLink({ item }: { item: LibraryReference }) {
  return (
    <span className="workspace-library-reference">
      <Link href={`/library/${item.id}`}>{item.title}</Link>
      {item.status === "archived" && (
        <span className="workspace-archived-label">Archived</span>
      )}
    </span>
  );
}

export function WorkspaceLibraryLinks({
  kind,
  destinationId,
  links,
  archived,
}: {
  kind: "project" | "quest";
  destinationId: string;
  links: WorkspaceLibrary | null;
  archived: boolean;
}) {
  const router = useRouter();
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [feedback, setFeedback] = useState("");
  const close = useCallback(() => setPicker(null), []);
  const add = useRef<HTMLButtonElement>(null);
  const mutation = useWorkspaceWrite();
  const headingId = `${kind}-library-title`;
  return (
    <section
      className="workspace-panel workspace-library-links"
      aria-labelledby={headingId}
    >
      <div className="workspace-heading">
        <h2 id={headingId}>Library</h2>
        {!archived && links && (
          <button
            ref={add}
            className="secondary-button"
            type="button"
            onClick={(event) => setPicker(event.currentTarget)}
          >
            Link saved item
          </button>
        )}
      </div>
      {!links && (
        <p role="status">Library links are unavailable. Reload to try again.</p>
      )}
      {links?.source && (
        <p className="workspace-library-source">
          <strong>Source item</strong>
          <ReferenceLink item={links.source} />
        </p>
      )}
      {links && !links.source && !links.items.length && (
        <p>No Library items linked yet.</p>
      )}
      {links && links.items.length > 0 && (
        <ul className="workspace-library-list">
          {links.items.map((item) => (
            <li key={item.id}>
              <ReferenceLink item={item} />
              {!archived && (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={mutation.pending}
                  onClick={() =>
                    void mutation.save(async () => {
                      await workspaceWrite(linksEndpoint, "DELETE", {
                        kind,
                        destinationId,
                        itemId: item.id,
                      });
                      setFeedback("Link removed.");
                      add.current?.focus();
                      router.refresh();
                    })
                  }
                >
                  Remove link<span className="sr-only"> to {item.title}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
      {picker && links && (
        <LibraryPicker
          opener={picker}
          onClose={close}
          excluded={[links.source?.id, ...links.items.map(({ id }) => id)]}
          onLink={async (itemId) => {
            await workspaceWrite(linksEndpoint, "POST", {
              kind,
              destinationId,
              itemId,
            });
            setFeedback("Item linked.");
            router.refresh();
          }}
        />
      )}
    </section>
  );
}

type PickerResult = {
  query: string;
  items: LibraryReference[];
  error?: string;
};

function LibraryPicker({
  opener,
  onClose,
  onLink,
  excluded,
}: {
  opener: HTMLElement;
  onClose: () => void;
  onLink: (id: string) => Promise<void>;
  excluded: (string | undefined)[];
}) {
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState("");
  const [result, setResult] = useState<PickerResult | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(
        `/api/library?${new URLSearchParams({ q: query, status: "active" })}`,
        { cache: "no-store", signal: controller.signal },
      )
        .then(async (response) => {
          if (!response.ok)
            throw new Error("Library items could not be loaded.");
          const { items } = (await response.json()) as {
            items: LibraryReference[];
          };
          if (!controller.signal.aborted) setResult({ query, items });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setResult({
              query,
              items: [],
              error: "Library items could not be loaded.",
            });
        });
    }, 100);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, retry]);

  const current = result?.query === query ? result : null;
  const options =
    current?.items.filter((item) => !excluded.includes(item.id)) ?? [];
  const visible = options.slice(0, 30);
  return (
    <WorkspaceForm
      title="Link a Library item"
      opener={opener}
      onClose={onClose}
      submitLabel="Link item"
      submitDisabled={!visible.some((item) => item.id === selection)}
      onSubmit={async (values) => onLink(field(values, "itemId"))}
    >
      <label>
        Search saved items
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelection("");
          }}
        />
      </label>
      {!current && <p role="status">Loading saved items…</p>}
      {current?.error && (
        <div>
          <p role="alert">{current.error}</p>
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              setResult(null);
              setRetry((value) => value + 1);
            }}
          >
            Retry
          </button>
        </div>
      )}
      {current && !current.error && options.length === 0 && (
        <p>No available items match.</p>
      )}
      {visible.length > 0 && (
        <fieldset className="workspace-library-picker">
          <legend>Library items</legend>
          {visible.map((item) => (
            <label key={item.id}>
              <input
                type="radio"
                name="itemId"
                value={item.id}
                checked={selection === item.id}
                onChange={() => setSelection(item.id)}
              />
              <span>
                {item.title}
                <small>{item.kind}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {options.length > 30 && (
        <p className="muted">
          Showing 30 matches. Narrow your search to see more.
        </p>
      )}
    </WorkspaceForm>
  );
}

export function LibraryItemLinks({
  item,
  destinations,
  projects,
}: {
  item: Pick<LibraryReference, "id" | "title" | "status">;
  destinations: LibraryDestinations | null;
  projects: ProjectOption[];
}) {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setOpener(null), []);
  const router = useRouter();
  const converted = destinations?.quests.find((quest) => quest.source);
  const hasUses = Boolean(
    destinations?.projects.length || destinations?.quests.length,
  );
  return (
    <section
      className="workspace-panel workspace-library-uses"
      aria-labelledby="library-uses-title"
    >
      <div className="workspace-heading">
        <h2 id="library-uses-title">Used in</h2>
        {item.status === "active" && destinations && !converted && (
          <button
            className="secondary-button"
            type="button"
            onClick={(event) => setOpener(event.currentTarget)}
          >
            Make quest
          </button>
        )}
      </div>
      {!destinations && (
        <p role="status">
          Linked destinations are unavailable. Reload to try again.
        </p>
      )}
      {destinations && !hasUses && (
        <p>No projects or quests use this item yet.</p>
      )}
      {hasUses && (
        <ul className="workspace-library-list">
          {destinations?.projects.map((project) => (
            <li key={project.id}>
              <Link href={`/quests/projects/${project.id}`}>
                {project.title}
              </Link>
              <span className="workspace-archived-label">
                {project.archived ? "Archived project" : "Project"}
              </span>
            </li>
          ))}
          {destinations?.quests.map((quest) => (
            <li key={quest.id}>
              <Link href={`/quests/${quest.id}`}>{quest.title}</Link>
              <span className="workspace-archived-label">
                {quest.source ? "Converted quest" : "Quest"}
                {quest.archived ? " · Archived project" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {opener && (
        <WorkspaceForm
          title="Make quest"
          opener={opener}
          onClose={close}
          submitLabel="Create quest"
          onSubmit={async (values) => {
            const { quest } = await workspaceWrite(
              `/api/library/${item.id}/quest`,
              "POST",
              {
                title: field(values, "title"),
                projectId: field(values, "projectId") || null,
              },
            );
            router.push(`/quests/${quest.id}`);
          }}
        >
          <label>
            Title
            <input
              name="title"
              defaultValue={item.title}
              required
              maxLength={200}
            />
          </label>
          <label>
            Project
            <select name="projectId" defaultValue="">
              <option value="">No project</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
        </WorkspaceForm>
      )}
    </section>
  );
}
