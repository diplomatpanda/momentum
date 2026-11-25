"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";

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

export function VaultLibrary() {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<VaultListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page) });
    if (query.trim()) params.set("q", query.trim());
    if (family) params.set("family", family);
    void fetch(`/api/library/vault?${params}`, {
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
          setData(body);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Vault could not be loaded.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [family, page, query, reload]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setPage(1);
    setQuery(
      (event.currentTarget.elements.namedItem("q") as HTMLInputElement).value,
    );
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
            name="q"
            defaultValue={query}
            placeholder="File name or folder"
            type="search"
          />
        </label>
        <label>
          <span>Family</span>
          <select
            value={family}
            onChange={(event) => {
              setLoading(true);
              setError(null);
              setFamily(event.target.value);
              setPage(1);
            }}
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
            onClick={() => {
              setLoading(true);
              setError(null);
              setReload((value) => value + 1);
            }}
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
      {!!items.length && (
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
                    <Link href={item.detailUrl} prefetch={false}>
                      {item.name}
                    </Link>
                  </h2>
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
                    href={item.detailUrl}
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
              onClick={() => {
                setLoading(true);
                setPage((value) => value - 1);
              }}
            >
              Previous
            </button>
            <span>Page {data?.page ?? page}</span>
            <button
              className="secondary-button"
              type="button"
              disabled={!data?.hasNext || loading}
              onClick={() => {
                setLoading(true);
                setPage((value) => value + 1);
              }}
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
  const [data, setData] = useState<VaultDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      <Link className="vault-back-link" href="/library/vault">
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
              <p className="vault-path">{item.path}</p>
            </div>
            <a
              className="button button-primary"
              href={item.downloadUrl}
              download
            >
              Download original bytes
            </a>
          </div>
          {item.libraryUrl && (
            <p className="vault-canonical">
              Canonical Library item:{" "}
              <Link href={item.libraryUrl}>open linked record</Link>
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
              <pre>{item.preview.text}</pre>
            </div>
          ) : (
            <div className="vault-empty">
              <h2>No inline preview</h2>
              <p>
                Download the original bytes to inspect this attachment. It is
                served privately with a download disposition.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
