# 0035. Map Obsidian work to Projects, Tasks, Quests and Notes

## Decision

Project Areas organize the catalog. A Project can have a parent Project. The top-level Project determines its descendants’ Area. Each authored sub-project keeps its own Project identity, lifecycle and context. A Quest groups Tasks that share an outcome.

The Library presents one Note with any applicable subtype tags. A link, gallery or tool can be a reusable resource. Review is an action on the same canonical Note. Preserve earlier URLs, attachments and review history when projecting existing Library kinds.

Weekly stores the owner’s ordered selections. A Task, Quest or Note review can occupy a position. Areas and Projects supply candidates and context. An import does not enroll its backlog in the current week. Completing a selected action updates its canonical record. Removing a review from Weekly leaves it available to review.

## Migration

Reconcile a stable private snapshot with accepted source identities and current destinations. Give every original a disposition. Keep generated views as evidence, preserve archived Notes separately and hold ambiguous duplicates, promotions and links for owner review. Creation dates and catalog ordering do not establish importance.

Import in reviewed batches. Retain the original source and a receipt for each mapping. A replay must reuse each destination, and a rollback must protect later edits and new references. Verify the hierarchy, weekly order, review outcome, source graph and attachment checksums on a disposable restore before switching the live workflow.
