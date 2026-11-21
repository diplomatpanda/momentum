# ADR 0002 — Library tags and unified search

Accepted for M1-03.

Momentum stores up to 12 normalized tag labels on each Library item in PostgreSQL. Per-item arrays keep tag edits in the existing versioned write with the title, text, and context. An empty array is the default for existing and newly captured records. A future milestone can extract shared tag records if it needs global renaming or labels across record types.

The Search endpoint groups live Library matches with explicitly labeled sample projects and quests. Literal matching preserves the existing ability to find raw URLs and phrases with punctuation. The database query ranks and limits Library matches before returning result metadata. The same result grouping can use persisted projects and quests when M2 adds them.
