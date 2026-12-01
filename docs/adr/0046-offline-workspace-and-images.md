# 0046. Offline workspace sync and reversible image storage

## Device and server responsibilities

Every browser of the private, single-owner installation prepares its own workspace on its first connected visit. The service worker stores a stateless shell and its executable assets. IndexedDB holds the owner-visible workspace, local files and pending changes. The installed app keeps its existing identity and Android share target. An initial download, browser storage capacity and a secure origin are prerequisites for offline availability. Browser storage can be removed by the user or evicted by the platform.

PostgreSQL is authoritative. A versioned projection feeds a resumable initial download and a commit-ordered cursor for subsequent changes, including removals. An expired cursor requires a new snapshot. Client-created records use stable UUIDs. A local transaction appends the operation and updates its visible record. On the server, the domain write, related changes and the idempotency receipt share a transaction. Protected actions have no offline command. An assignment started while disconnected is a cancellable intent. Admission checks the task, expected companion, effective prompt, scope, grants and runner before creating a run.

Independent workspace fields can merge. Competing changes to the same field, ordering and archive state require review. Local unsynced data survives a server resnapshot and an app update. Legacy captures, share drafts and pinned copies keep their original storage identities during the transition.

## Original image identity

An attachment continues to identify the exact original bytes by SHA-256. The private publisher may store a smaller representation with its own checksum and codec. A candidate must decode to the original length and checksum before publication. Existing download, portable export and restore contracts continue to address the original. All occurrences of the same original can share one representation. Browser upload and server publication use separate durable acknowledgements.

The one-time image maintenance job operates only on referenced workspace assets, including archived records. Historical bundles and application artwork remain independent. Inventory, verified backup and restore, bounded publication, independent verification and delayed reclaim are distinct steps. Report measured physical storage savings separately from projected savings.
