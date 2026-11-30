"use client";

import { useEffect, useRef, useState } from "react";

export type RelationshipTargetKind = "library" | "project" | "quest";

export type RelationshipTargetOption = {
  id: string;
  title: string;
  unavailableReason?: string;
};

export function PeopleRelationshipTargetPicker({
  personId,
  initialKind = "library",
  linking = false,
  onLink,
}: {
  personId: string;
  initialKind?: RelationshipTargetKind;
  linking?: boolean;
  onLink: (kind: RelationshipTargetKind, targetId: string) => void;
}) {
  const [kind, setKind] = useState<RelationshipTargetKind>(initialKind);
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState("");
  const [options, setOptions] = useState<RelationshipTargetOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const retryRef = useRef<HTMLButtonElement>(null);

  async function load(nextKind: RelationshipTargetKind, nextQuery = "") {
    const requestNumber = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ kind: nextKind, limit: "30" });
      if (nextQuery.trim()) params.set("q", nextQuery.trim());
      const response = await fetch(`/api/people/targets?${params}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Canonical targets unavailable.");
      const body = (await response.json()) as {
        targets?: RelationshipTargetOption[];
      };
      if (requestNumber !== sequence.current) return;
      setOptions(body.targets ?? []);
      setTargetId("");
    } catch (cause) {
      if (requestNumber !== sequence.current) return;
      if ((cause as { name?: string }).name === "AbortError") return;
      setOptions([]);
      setError("Canonical targets could not be loaded.");
    } finally {
      if (requestNumber === sequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(kind), 0);
    return () => window.clearTimeout(timer);
    // The initial kind is intentionally loaded once by this workflow owner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (error) retryRef.current?.focus();
  }, [error]);

  return (
    <div className="people-link-form" data-testid="relationship-target-picker">
      <label htmlFor={`relationship-kind-${personId}`}>Link type</label>
      <select
        id={`relationship-kind-${personId}`}
        value={kind}
        disabled={linking || loading}
        onChange={(event) => {
          const nextKind = event.target.value as RelationshipTargetKind;
          setKind(nextKind);
          setQuery("");
          void load(nextKind);
        }}
      >
        <option value="library">Library</option>
        <option value="project">Project</option>
        <option value="quest">Quest</option>
      </select>
      <label htmlFor={`relationship-target-search-${personId}`}>
        Search canonical targets
      </label>
      <input
        id={`relationship-target-search-${personId}`}
        type="search"
        value={query}
        placeholder="Search targets by title"
        disabled={linking || loading}
        onChange={(event) => {
          const nextQuery = event.target.value;
          setQuery(nextQuery);
          void load(kind, nextQuery);
        }}
      />
      {error && (
        <p className="form-note" role="alert">
          {error}{" "}
          <button
            ref={retryRef}
            type="button"
            className="text-button"
            onClick={() => void load(kind, query)}
          >
            Retry target list
          </button>
        </p>
      )}
      <label htmlFor={`relationship-target-${personId}`}>
        Canonical target
      </label>
      <select
        id={`relationship-target-${personId}`}
        value={targetId}
        disabled={loading || options.length === 0 || linking}
        onChange={(event) => setTargetId(event.target.value)}
      >
        <option value="">Choose a target</option>
        {options.map((option) => (
          <option
            key={option.id}
            value={option.id}
            disabled={Boolean(option.unavailableReason)}
          >
            {option.title}
            {option.unavailableReason ? ` · ${option.unavailableReason}` : ""}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="secondary-button"
        disabled={!targetId || linking || loading}
        onClick={() => onLink(kind, targetId)}
      >
        {linking ? "Linking…" : "Add canonical link"}
      </button>
    </div>
  );
}
