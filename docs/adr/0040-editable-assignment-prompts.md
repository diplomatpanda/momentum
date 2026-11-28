# ADR 0040 — Versioned live assignment prompt snapshots

Accepted for the editable quest-assignment prompt.

Momentum stores one owner-scoped, versioned assignment template. Server-side
preflight copies its body and version into live run scope, so a queued run is
stable when the owner edits the template later. Simulated runs retain their
existing deterministic behavior and do not read the editable prompt.

The editable text is rendered as the user message. The protected runner system
message remains server-owned and keeps the deny-all and source-safety rules.
The required `{{context}}` variable receives the bounded, already-authorized
structured context. Template variables are allowlisted and validated before
persisting. Existing run scopes without a prompt snapshot continue through the
legacy prompt path.

The workstation relay carries the rendered text around the context slot and
the approved context fields. Its executor inserts the structured context once
and adds the protected framing. Release the web app, worker, and workstation
executor together so all live quest runners honor the saved template.

The default template is available before the first edit. Full database backups
preserve the saved workspace prompt. Its version is part of the assignment
fingerprint and edits take effect on future confirmations.
Selected project bundles retain the destination workspace's prompt settings
and use the existing portable run format.
