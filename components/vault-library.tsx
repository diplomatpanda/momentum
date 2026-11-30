"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  readVaultSourceQuery,
  vaultSourceHref,
  type VaultSourceQuery,
} from "../lib/vault-source-query";

type VaultItem = {
  id: string;
  path: string;
  name: string;
  size: number;
  family: string;
  libraryId?: string;
  libraryUrl?: string;
  detailUrl: string;
  downloadUrl: string;
  previewAvailable: boolean;
};

type VaultListResponse = {
  available?: boolean;
  items?: VaultItem[];
  page?: number;
  pageSize?: number;
  hasNext?: boolean;
  total?: number;
  families?: string[];
  error?: string;
};

type VaultDetailResponse = {
  item?: VaultItem & {
    preview: { kind: "text"; text: string; truncated: boolean } | null;
  };
  error?: string;
};

function formatBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function familyLabel(family: string) {
  return family
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map((part) => part[0].toLocaleUpperCase() + part.slice(1))
    .join(" ");
}

function folderPath(path: string) {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join(" / ") : "Vault root";
}

function safeMarkdown(text: string): ReactNode[] {
  return text.split(/\r?\n/).map((line, index) => {
    const withoutHtml = line.replace(/<[^>]*>/g, "");
    const safeText = withoutHtml
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    const heading = safeText.match(/^(#{1,6})\s+(.*)$/);
    if (heading) return <h3 key={index}>{heading[2]}</h3>;
    if (/^\s*[-*+]\s+/.test(safeText))
      return <li key={index}>{safeText.replace(/^\s*[-*+]\s+/, "")}</li>;
    if (/^\s*>\s?/.test(safeText))
      return (
        <blockquote key={index}>{safeText.replace(/^\s*>\s?/, "")}</blockquote>
      );
    if (!safeText.trim()) return <div aria-hidden="true" key={index} />;
    return <p key={index}>{safeText}</p>;
  });
}

export function VaultLibrary() {
  const context = readVaultSourceQuery(useSearchParams());
  const { query, family, page } = context;
  const requestUrl = vaultSourceHref("/api/library/vault", context);
  const searchInput = useRef<HTMLInputElement>(null);
  const previousQuery = useRef(query);
  const [result, setResult] = useState<{
    requestUrl: string;
    reload: number;
    data?: VaultListResponse;
    error?: string;
  }>();
  const [reload, setReload] = useState(0);
  const data = result?.data;
  const loading = result?.requestUrl !== requestUrl || result.reload !== reload;
  const error = loading ? null : result.error;

  function updateList(next: VaultSourceQuery) {
    const href = vaultSourceHref("/library/vault", next);
    if (href === location.pathname + location.search) {
      setReload((value) => value + 1);
    } else {
      window.history.pushState(null, "", href);
    }
  }

  useEffect(() => {
    if (previousQuery.current === query) return;
    previousQuery.current = query;
    if (searchInput.current) searchInput.current.value = query;
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(requestUrl, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json()) as VaultListResponse;
        if (!response.ok)
          throw new Error(body.error ?? "Vault could not be loaded.");
        return body;
      })
      .then((body) => {
        if (!controller.signal.aborted) {
          setResult({ requestUrl, reload, data: body });
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setResult((previous) => ({
            requestUrl,
            reload,
            data: previous?.data,
            error:
              reason instanceof Error
                ? reason.message
                : "Vault could not be loaded.",
          }));
        }
      });
    return () => controller.abort();
  }, [requestUrl, reload]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateList({ query: searchInput.current?.value ?? "", family, page: 1 });
  }

  const items = data?.items ?? [];
  return (
    <section className="vault-page" aria-labelledby="vault-title">
      <div className="vault-heading">
        <div>
          <Link className="vault-back-link" href="/library">
            ← Library
          </Link>
          <span className="eyebrow">Read-only source copy</span>
          <h1 id="vault-title">Obsidian originals</h1>
          <p>
            Browse the private source copy without changing the original vault.
          </p>
        </div>
        <span className="vault-safety-note">
          Original files stay in Obsidian
        </span>
      </div>

      <form className="vault-filters" role="search" onSubmit={submit}>
        <label>
          <span>Search source copy</span>
          <input
            ref={searchInput}
            name="q"
            defaultValue={query}
            placeholder="File name or folder"
            type="search"
            autoFocus
          />
        </label>
        <label>
          <span>Family</span>
          <select
            value={family}
            onChange={(event) =>
              updateList({ query, family: event.target.value, page: 1 })
            }
          >
            <option value="">All families</option>
            {(data?.families ?? []).map((value) => (
              <option key={value} value={value}>
                {familyLabel(value)}
              </option>
            ))}
          </select>
        </label>
        <button className="button button-primary" type="submit">
          Search
        </button>
      </form>

      {loading && (
        <p className="form-note" role="status">
          Loading source copy…
        </p>
      )}
      {error && !loading && (
        <div className="demo-callout" role="alert">
          <strong>Vault unavailable.</strong>
          <span>{error}</span>
          <button
            className="secondary-button"
            type="button"
            onClick={() => setReload((value) => value + 1)}
          >
            Retry
          </button>
        </div>
      )}
      {!loading && !error && data?.available === false && (
        <div className="vault-empty">
          <h2>No source copy is available</h2>
          <p>
            The private archive has not been configured. The original Obsidian
            vault is unchanged.
          </p>
        </div>
      )}
      {!loading && !error && data?.available !== false && !items.length && (
        <div className="vault-empty">
          <h2>No matching source files</h2>
          <p>Try a different search or family filter.</p>
        </div>
      )}
      {!loading && !error && items.length > 0 && (
        <>
          <p className="vault-result-count" role="status">
            {data?.total ?? items.length} source files
          </p>
          <div className="vault-file-list" aria-label="Vault source files">
            {items.map((item) => (
              <article className="vault-file-card" key={item.id}>
                <div className="vault-file-main">
                  <span className="vault-family">
                    {familyLabel(item.family)}
                  </span>
                  <h2>
                    <Link
                      href={vaultSourceHref(item.detailUrl, context)}
                      prefetch={false}
                    >
                      {item.name}
                    </Link>
                  </h2>
                  <p className="vault-folder">
                    Folder: {folderPath(item.path)}
                  </p>
                  <p className="vault-path">{item.path}</p>
                  <p className="vault-meta">
                    {formatBytes(item.size)}
                    {item.previewAvailable
                      ? " · text preview"
                      : " · attachment"}
                  </p>
                </div>
                <div className="vault-file-actions">
                  {item.libraryUrl && (
                    <Link
                      className="secondary-button"
                      href={item.libraryUrl}
                      prefetch={false}
                    >
                      Open Library item
                    </Link>
                  )}
                  <Link
                    className="text-button"
                    href={vaultSourceHref(item.detailUrl, context)}
                    prefetch={false}
                  >
                    View details
                  </Link>
                </div>
              </article>
            ))}
          </div>
          <nav className="vault-pagination" aria-label="Vault pages">
            <button
              className="secondary-button"
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => updateList({ ...context, page: page - 1 })}
            >
              Previous
            </button>
            <span>Page {data?.page ?? page}</span>
            <button
              className="secondary-button"
              type="button"
              disabled={!data?.hasNext || loading}
              onClick={() => updateList({ ...context, page: page + 1 })}
            >
              Next
            </button>
          </nav>
        </>
      )}
    </section>
  );
}

export function VaultFileDetail({ id }: { id: string }) {
  const context = readVaultSourceQuery(useSearchParams());
  const [data, setData] = useState<VaultDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [findText, setFindText] = useState("");
  const [previewMode, setPreviewMode] = useState<"text" | "rendered">("text");
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/library/vault/${encodeURIComponent(id)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json()) as VaultDetailResponse;
        if (!response.ok)
          throw new Error(body.error ?? "Source file could not be loaded.");
        return body;
      })
      .then(setData)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Source file could not be loaded.",
          );
      });
    return () => controller.abort();
  }, [id]);

  const item = data?.item;
  return (
    <section className="vault-page" aria-labelledby="vault-detail-title">
      <Link
        className="vault-back-link"
        href={vaultSourceHref("/library/vault", context)}
      >
        ← Source copy
      </Link>
      {error && (
        <div className="demo-callout" role="alert">
          <strong>Source unavailable.</strong>
          <span>{error}</span>
        </div>
      )}
      {!error && !item && (
        <p className="form-note" role="status">
          Loading source file…
        </p>
      )}
      {item && (
        <>
          <div className="vault-heading">
            <div>
              <span className="eyebrow">{familyLabel(item.family)}</span>
              <h1 id="vault-detail-title">{item.name}</h1>
              <p className="vault-folder">Folder: {folderPath(item.path)}</p>
              <p className="vault-path">{item.path}</p>
              <p className="vault-meta">
                {formatBytes(item.size)}
                {item.previewAvailable ? " · text file" : " · attachment"}
              </p>
            </div>
            <a
              className="button button-primary"
              href={item.downloadUrl}
              download
            >
              Download original file
            </a>
          </div>
          {item.libraryUrl && (
            <p className="vault-canonical">
              <Link className="secondary-button" href={item.libraryUrl}>
                Open Library item
              </Link>
            </p>
          )}
          {item.preview ? (
            <div className="vault-preview">
              <div className="vault-preview-header">
                <h2>Plain-text preview</h2>
                <span>
                  {item.preview.truncated
                    ? "Preview capped at 64 KB"
                    : "Read-only"}
                </span>
              </div>
              {/\.(?:md|markdown)$/i.test(item.path) && (
                <div
                  className="vault-preview-tabs"
                  role="tablist"
                  aria-label="Preview mode"
                >
                  <button
                    className="secondary-button"
                    type="button"
                    role="tab"
                    aria-selected={previewMode === "text"}
                    onClick={() => setPreviewMode("text")}
                  >
                    Text
                  </button>
                  <button
                    className="secondary-button"
                    type="button"
                    role="tab"
                    aria-selected={previewMode === "rendered"}
                    onClick={() => setPreviewMode("rendered")}
                  >
                    Rendered Markdown
                  </button>
                </div>
              )}
              <label className="vault-find">
                <span>Find in file</span>
                <input
                  type="search"
                  value={findText}
                  onChange={(event) => setFindText(event.target.value)}
                  placeholder="Search this preview"
                />
              </label>
              {findText &&
                !item.preview.text
                  .toLocaleLowerCase()
                  .includes(findText.toLocaleLowerCase()) && (
                  <p className="form-note" role="status">
                    No matches in this preview.
                  </p>
                )}
              {previewMode === "rendered" &&
              /\.(?:md|markdown)$/i.test(item.path) ? (
                <div className="vault-markdown-preview">
                  {safeMarkdown(item.preview.text)}
                </div>
              ) : (
                <pre>{item.preview.text}</pre>
              )}
            </div>
          ) : (
            <div className="vault-empty">
              <h2>No inline preview</h2>
              <p>
                Download the original file to inspect this attachment. It is
                served privately with a download disposition.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
