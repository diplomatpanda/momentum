# 0038. Archive Tasks while preserving their identities

## Decision

Store Task archive state separately from progress. Archiving records a timestamp on the same Task so existing source, prerequisite, recurrence, and run references stay valid. The archive transaction removes its direct entry from the current Weekly list and versions that list when it changes. Restoring the Task makes it available to plan again. Earlier Weekly selections remain readable.

The Tasks list follows Project ancestry and real Quest membership. A Task can belong to a Quest in a different Project, and its direct Project link remains available on the Task detail. Active task views and assignment eligibility exclude archived Tasks. An unfinished archived prerequisite continues to block its dependents until the owner removes it or restores and finishes the prerequisite.
