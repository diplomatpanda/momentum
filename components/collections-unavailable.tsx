export function CollectionsUnavailable({ retryHref }: { retryHref: string }) {
  return (
    <section
      className="collection-index"
      aria-labelledby="collections-unavailable"
    >
      <span className="eyebrow">Manual review</span>
      <h1 id="collections-unavailable">Collections unavailable</h1>
      <p className="form-error" role="alert">
        Workspace data could not be loaded.
      </p>
      <a className="secondary-button" href={retryHref}>
        Try again
      </a>
    </section>
  );
}
