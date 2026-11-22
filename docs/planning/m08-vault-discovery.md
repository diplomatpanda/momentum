# M8 — Understand the Obsidian vault

**Inventory verified. Coverage reopened.** Two matching scans and the weekly workflow are recorded in the [audit results](../vault-audit/README.md). The [expanded matrix](../vault-audit/workflow-map.md) covers galleries, review collections, memory notes, people and other vault material. M23–M25 own the new capabilities. M26 uses the matrix to select and verify migration batches.

The owner should be able to pick a migration batch knowing which daily workflows it carries, which information survives, and which files still need Obsidian. The preliminary read-only HQ inventory counted **1,387 Markdown files**, including **495 with wikilinks** and **92 with Dataview blocks**. These exploratory counts came from a live directory and can change. Use M8-01 to establish a reproducible baseline. A note can appear in several groups, and a query block alone says little about how often the owner uses a dashboard.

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
