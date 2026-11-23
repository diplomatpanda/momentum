# M13-03 portfolio recovery profile (held)

This profile records the recovery work required before nonempty portfolio
state is accepted by the readable M20 export/restore contract. The current
slice adds only a narrow empty-0027 compatibility fence: default portfolio
fields, receipts, and quest events must remain empty, and no portfolio record
is exported or restored.

## Migration order

`0027_portfolio` remains ordered after the reserved `0024`, `0025`, and `0026`
migrations. The M13-03 implementation may be exercised against a database that
has the portfolio migration, but only an empty/default `0027` destination is a
portable restore target in this slice. Nondefault fields, receipts, and quest
events remain refused before any asset or workspace writes.

The application readiness check for the held port must require the exact
`0027_portfolio` ledger marker and probe `projects`/`quests` priority and target
window columns plus `portfolio_batch_receipts` and `quest_events`. A migration
row without those storage probes is not readiness. The disposable storage proof
is separate from M20 recovery and may run while 0024–0026 remain the preceding
release gates.

## Exact recovery additions required later

The recovery implementation must choose and test an explicit profile for:

- `projects.priority`, `projects.target_start_date`, and
  `projects.target_end_date`;
- `quests.priority`, `quests.target_start_date`, and `quests.target_end_date`;
- `portfolio_batch_receipts`, including request fingerprint, HTTP outcome,
  normalized result, and owner scope;
- `quest_events`, including ordered sequence, request identity, event payload,
  owner-scoped quest reference, and replay history.

The profile must define deterministic field normalization, date-only values,
row ordering, and checksums. It must preserve batch receipts and standalone
quest history without inventing records for bundles that predate the profile.
Template provenance and grouping/relation provenance remain governed by their
existing contracts; this profile must not silently copy or synthesize them.

## Required gates before acceptance

The empty/default 0027 target is covered by the narrow compatibility fence.
The remaining profile must add a new versioned export/restore contract and
fixture together. Verify a full 0027 target, equal replay, changed receipt
payload rejection, stale/partial batch history, and a target with nonempty
portfolio tables before any asset or workspace writes. Extend the disposable
migration/table inventory only when that full profile is explicitly reviewed.
