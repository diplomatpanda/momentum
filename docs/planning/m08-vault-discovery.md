# M8 — Understand the source vault

**Complete.** The audit reconciles two matching scans and records the owner's workflow decisions for the [11 content families](../vault-audit/workflow-map.md#content-coverage-and-acceptance). M22–M25 own the remaining workflow capabilities. The [M26 handoff](../vault-audit/README.md) includes the baseline fixture and expanded synthetic acceptance cases.

The owner can pick a migration batch knowing which workflows it carries, which information survives, and which files need source-only preservation. The verified HQ inventory counted **2,028 included files**, including **1,387 Markdown notes**. A note can appear in several content families. The audit distinguishes file indicators from the workflows the owner confirmed.

Momentum already has canonical Library records, project checkpoints, quests and source references. Its current model has no general-purpose vault importer or Dataview interpreter. Use those existing entities as the initial mapping vocabulary. [Data model](../../DATA_MODEL.md) · [Canonical references](../adr/0004-canonical-library-references.md)

## Work packages

1. **M8-01 · First PR — repeatable inventory.** Define the counting rules and build a synthetic miniature vault covering a note, a task, an alias, an embed and a query. Run a local read-only inventory on a snapshot of the selected vault. Count visible source files and file types separately from plugin configuration, caches and trash. Record the tool revision, counting rules, snapshot time and manifest fingerprint in the private evidence, alongside coverage, unreadable files and exclusions. Store only aggregate counts and synthetic examples in the repo.
2. **M8-02 · Content and workflow map.** Sample each observed family, including rare structures that carry relationships. For each, record how the owner finds, updates and uses it, its frequency, the candidate destination, what survives, and a check that proves it. Cover frontmatter types, tags, aliases, relative and ambiguous wikilinks, heading/block references, embeds, attachment formats, checkbox states, journals, dashboards and plugin-specific syntax. Keep uncertain classifications visible. Confirm the purpose of frequently reused dashboards with the owner before proposing equivalents.
3. **M8-03 · Pilot selection and roadmap update.** Choose a representative project with a task, a reused note and an attachment. Deliver a sanitized expected-results manifest to [M26](m26-vault-migration.md). Group the rest into independently reviewable batches, listing what each batch depends on.

## Turn findings into milestones

For each gap, record frequency, user intent, the consequence of losing it, and a reproducible example. Extend an existing brief when its exit test covers the gap. Record a source-preservation decision when later retrieval meets the need. Create a numbered brief when a distinct workflow needs its own deliverable and exit test. For example, duplicate alias targets belong in link reconciliation. A dashboard the owner uses every week to choose work could warrant a live-view milestone.

M8 owns authoring the new brief and updating both the [index](README.md) and [roadmap](../../ROADMAP.md) in the same PR. Allocate the next free ID against current main and the active roadmap. Before merge, refresh the index from main and check that every ID occurs once. Renumber the proposed brief and its links if another finding has claimed the ID. Include the finding, dependencies, affected migration batches, first reviewable task, and acceptance scenario. Leave unrelated batches eligible to proceed.

## Exit evidence

A reviewer can follow every sampled family to a destination, an explicit preservation choice or a documented open decision. Counts reconcile to the inventory and every proposed milestone cites a workflow finding. The source snapshot is unchanged, the portable report reveals no note text or personal file names, and M26 can rehearse its pilot from synthetic examples alone.
