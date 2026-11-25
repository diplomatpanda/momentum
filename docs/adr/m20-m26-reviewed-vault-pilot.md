# Reviewed vault pilot and accepted batch recovery

The import starts from a private snapshot and a bounded preview of one project,
its reviewed tasks, source notes and a supported attachment. Ambiguous targets
remain visible for review. Plugin and query text stays inert in the original
Markdown. Existing Momentum records keep their identity and versions.

When the reviewed project and attachment come from separate parts of the
vault, approve them as two independent batches. Each split review binds two
source files and one exact task or attachment occurrence to its destination
plan. The task link must be authored on the selected task row. The media
type must match the inspected file bytes. Split reviews use the same durable
writer, receipts, and accepted-batch recovery profile.

Core family manifests select several notes, projects, task rows, and authored
links within the existing ledger bounds. They use the same destination types
and recovery profile as the pilots. A plain original note from an earlier
accepted batch can be a reviewed dependency. Its apply receipt records reuse
of the same identity and version, and rollback preserves it.

The owner CLI verifies every file in the reviewed closure. Approval binds the
source and destination plans and remains revocable. Apply creates records within
a fenced transaction using the existing ledger, canonical workspace tables and
checksum-addressed asset store. A lost response can replay the committed
receipt. A conflicting destination requires review.

Reconciliation checks record versions, source links and media bytes against the
apply receipts. Acceptance records the exact reconciliation checksum after the
owner reviews the result. Undo can archive the unchanged pilot project and
notes, retire its note relations and remove its own links. An edited or
subsequently referenced batch stays available for individual review. Original
Markdown and managed media remain recoverable.

Generated workspace IDs use a v4-shaped deterministic layout, as in the
existing recurrence materializer. This keeps imported records readable
through the previous deployed image's Library and workspace routes.

An accepted vault batch has its own M20 profile. Its bundle includes the
selected forward graph, review, ledger entries, apply proofs and acceptance.
For managed media it preserves the applied attachment and its authored
gallery occurrence. An absent or changed occurrence fails validation
against the applied attachment receipt.
Restore requires a fresh attested disposable destination or exact replay.
Existing project, collection and People formats retain their checked contracts.

Preview runs locally. Admission requires the verified acquisition alongside
the snapshot, except in disposable fixture tests. Approval and acceptance
are explicit operator commands.
A revocation prevents apply and acceptance. Reversing an unapplied decision
requires no workspace change. An applied batch can still be reversed with a
fresh confirmation of its exact apply receipt.
