# ADR 0002 — Library tags and unified search

Accepted for M1-03.

Momentum stores up to 12 normalized tag labels on each Library item in PostgreSQL. Per-item arrays keep tag edits in the existing versioned write with the title, text, and context. An empty array is the default for existing and newly captured records. A future milestone can extract shared tag records if it needs global renaming or labels across record types.

The Search endpoint introduced separate groups for Library, project, and quest matches. As of M2-01 all three groups use persisted records and link directly to their details. Literal matching preserves the ability to find raw URLs and phrases with punctuation. PostgreSQL ranks and limits matches before returning result metadata. Demo search stays local to the fixture gallery.

The quick search keeps its ten-match Library limit. When capped, it can open a
25-card page using the same Library ranking and exact tag filter. The continuation
uses rank, the full PostgreSQL timestamp and the record ID, and is tied to the
current criteria. Search restores its criteria and focused row on browser Back
using that tab's history entry. Saved details retain their canonical URLs.
