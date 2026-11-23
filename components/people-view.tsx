"use client";

import { useCallback, useEffect, useState } from "react";

type Person = {
  id: string;
  displayName: string;
  organization: string | null;
  notes: string;
  contactChannels: Array<{ kind: string; value: string; label?: string }>;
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

export function PeopleView() {
  const [people, setPeople] = useState<Person[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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

  const decide = async (
    candidate: Candidate,
    decision: "keep_separate" | "approval_for_later_merge",
  ) => {
    const response = await fetch(`/api/people/candidates/${candidate.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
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
      </div>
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
      {!loading && !error && people.length === 0 && (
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
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
