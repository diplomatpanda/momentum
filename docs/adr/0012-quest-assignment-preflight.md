# Quest assignment preflight

Accepted for M21-01.

Quest and Crew assignment, retry, and revision use the same server-side scope builder. The preview includes the selected inputs, companion instructions, permissions, and current runner metadata. Confirmation compares a fingerprint of those inputs with a fresh evaluation in the enqueue transaction. The existing request ID deduplicates an already accepted submission. New
quest assignments and run commands bind the key to a digest of the confirmed
request. An exact retry returns the stored outcome before current-state checks.
A different payload under the same key conflicts. Receipts created before this
change retain their historical target and action checks.

The attempt stores the confirmed metadata with the execution scope so run detail can reproduce the assignment after a profile or source changes. The worker checks live permissions, source eligibility, and runner compatibility at execution. The accepted snapshot records the scope authorized at Start or confirmation.

For new assignments, Start requests the preflight and submits its fingerprint
as a single owner action. The client retains the enqueue payload's request ID
and fingerprint if the response is lost. Retry and revision keep a separate
preview and confirmation step.

For Auto, preflight ranks enabled companions with effective Draft writing and
available saved runners. It matches task, notes, and related metadata locally.
The resolved companion and existing draft scope go through the same validation
and fingerprint as a manual assignment. The client replays the resolved
payload after a lost response. A change in live or simulated availability
before preflight returns a conflict so the owner can start again with current
options.
