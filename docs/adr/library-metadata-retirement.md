# Retire Library capture metadata and generated collections

Library captures store the submitted body, and edits keep the original body
for provenance. The retirement migration removes the separate Context,
Review stage, and Priority fields from active and archived Library items.

Stage and Priority powered the only supported generated rule. The migration
removes generated collections and their decisions, receipts, and refresh
proofs. Each Library item keeps its canonical ID and its other relationships.
Manual collections and the Movement Review inbox keep their membership and
decisions.

The offline read epoch changes so devices fetch a clean projection. Queued
writes keep their restore generation and drop retired fields during replay.
Portable recovery accepts legacy source records only after validating the
source and discards retired data before inserting anything.

The Unraid cutover keeps a verified rollback snapshot through deployment.
After a clean backup passes an isolated restore, managed backups with
retired data can be removed through the reviewed retirement procedure.
