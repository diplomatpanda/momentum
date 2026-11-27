# ADR 0033 — Preserve the prior quest draft during revision

## Decision

Quest Request changes attempts may carry the approved full draft or its first\n4,000 characters as a
checksum-bound, size-bounded `priorArtifact` in the new run scope. The server
loads it from the prior run, verifies the prior run belongs to the same quest,
and keeps a fresh assignment preflight fingerprint for the new attempt.

Adapters receive the prior draft as explicitly labeled context. The worker
verifies the prior run, full artifact checksum, exact approved text, and\ncontinued eligibility of the required Library sources before dispatch. A missing, oversized or
tampered prior artifact fails closed.

## Consequences

Revision preserves the original immutable artifact and makes the prior draft
available to Mock, OpenCode and workstation adapters. The scope is larger and
the previous draft is copied once per revision, so the 16 KiB prior-draft
limit remains below the existing 32 KiB run-scope limit. Retry of failed runs
does not implicitly include a prior artifact.

Enable `MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION=1` after upgrading the web,\nworker, and any enrolled workstation executor together. Turn off new sends\nand drain this work before rolling a worker or executor back. Historical\nrevision requests that omit the field use the existing feedback-only path.\n