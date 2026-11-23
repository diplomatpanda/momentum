# ADR 0023 — Owner-scoped workspace templates

Accepted for the basic M13-02 template slice.

Project and quest templates are versioned, owner-scoped records. A project
template owns an ordered set of quest templates. Composite owner/id foreign
keys prevent a template or apply receipt from targeting another owner’s rows.
Template application uses one transaction-local boundary for the created
project or target quest, all canonical project events, and a durable request
receipt.

The receipt stores a hash and normalized payload containing mode, template ID
and version, child order and fields, request IDs, and optional target project
version. Replaying the same request returns the original IDs. Reusing the
request with changed inputs, a stale template or target version, a closed
target, a cross-owner target, or a conflicting request ID fails without
committing partial rows. Created rows retain their source template ID, kind and
version. Preview is read-only. Recurrence, schedules, dependencies and agent
execution remain outside this slice.
