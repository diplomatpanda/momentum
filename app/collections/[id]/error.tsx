"use client";

export default function CollectionError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <section className="collection-index" aria-labelledby="collection-error">
      <span className="eyebrow">Manual review</span>
      <h1 id="collection-error">Collection unavailable</h1>
      <p className="screen-description">
        This review could not be loaded. Your saved items are unchanged.
      </p>
      <p className="form-error" role="alert">
        Workspace unavailable. Try again in a moment.
      </p>
      <button type="button" className="secondary-button" onClick={reset}>
        Try again
      </button>
    </section>
  );
}
