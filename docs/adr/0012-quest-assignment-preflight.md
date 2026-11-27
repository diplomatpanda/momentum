# Quest assignment preflight

Accepted for M21-01.

Quest and Crew assignment, retry, and revision use the same server-side scope builder. The preview includes the selected inputs, companion instructions, permissions, and current runner metadata. Confirmation compares a fingerprint of those inputs with a fresh evaluation in the enqueue transaction. The existing request ID deduplicates an already accepted submission. New
quest assignments and run commands bind the key to a digest of the confirmed
request. An exact retry returns the stored outcome before current-state checks.
A different payload under the same key conflicts. Receipts created before this
change retain their historical target and action checks.

The attempt stores the confirmed metadata with the execution scope so run detail can reproduce the assignment after a profile or source changes. The worker checks live permissions, source eligibility, and runner compatibility at execution. The accepted snapshot records what the owner reviewed.
