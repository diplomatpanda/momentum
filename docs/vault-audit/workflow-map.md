# HQ workflow map and migration batches

The owner used the dashboard to keep a short list of what was important that week. One old query identified which open tasks were available. Preserve the weekly decision and its links back to the work. Keep query text as source evidence for understanding the old system.

## What the dashboard actually selected

One Tasks query selects a particular source path, filters unfinished tasks to those unblocked and starting before tomorrow, and sorts by creation date. The scoped source contained 126 checkbox lines, all open, with creation markers and no explicit start markers. In Obsidian Tasks a missing start date passes this particular cutoff. These are 126 source rows, not a measurement of what appeared on screen. Global plugin settings and historical task state were outside the audit. [Tasks date filters](https://publish.obsidian.md/tasks/Queries/Filters)

Other queries serve different purposes. A single query groups open items by tag and applies a limit. Another 360 query blocks filter open items by tag and path and sort by description. Those are 360 occurrences of a pattern, with no evidence that the owner used it 360 times. Dataview tables also group project/type or area records and sort them by status and name. Table order, file modification time and task creation date supply no reliable evidence of weekly importance.

The shipped Hideout can select a next quest and show up to three attention items, including pending run reviews, blockers and ready work. Runs retains review decisions. Neither stores an owner's weekly selection. M13 covers quest dependencies and portfolio priorities, and M17 covers an on-demand briefing. M22 owns the week, membership and completion behavior. [Hideout selection](../../lib/db/hideout.ts) · [M13](../planning/m13-quest-planning.md) · [M17](../planning/m17-movement.md) · [M22](../planning/m22-weekly-shortlist.md)

## Family decisions

Counts overlap. File patterns measure representation in this snapshot. Only the owner walkthrough establishes the purpose of the weekly list.

| Family and evidence | How it is used or recognized | Destination, preservation decision and proof |
| --- | --- | --- |
| Projects, areas and status-bearing notes | Project keys carried values in 360 notes. There were 368 status fields, 686 state fields and 76 area fields in the sampled top-level property scan. Dashboard rows lead back to source records. | M14 previews project or reference mapping per family. Retain original Markdown, property names, scalar types and list order. An owner-reviewed state mapping must reopen the intended project. Unknown states stay in the original properties. |
| Checkbox tasks and dependencies | Sources contain open work, sometimes addressed through a dashboard. A single note can represent many independent tasks. | One source note can link many quests. Preserve the checkbox marker, location, dates and dependency markers. Do not infer importance from being open. Check that completing one imported quest leaves the other quests and original snapshot intact. |
| Weekly, journal and calendar material | A filename/path heuristic found 73 calendar or journal candidates. Nine names and 19 note headings separately indicated weekly material. These indicators can overlap. | Keep history as dated Library notes. Promote explicitly selected tasks separately. Open the historical note with its original sections and distinguish it from the current week's working list. |
| Notes, references and reusable sources | 299 notes lacked a leading frontmatter block. The private sample includes a source reached from multiple notes. | Preserve the body, tags, aliases and original spelling in one canonical Library item. Follow it from each referring project. Resolve heading or block references only when the source anchor matches. Report missing or ambiguous targets. |
| Inline media and other attachments | Images, video, PDFs, tables and machine-readable files occur alongside notes. The private sample traced an actual embedding note to an attachment. | Copy approved bytes by checksum in M14. Keep the source-relative reference and provide a readable fallback where rendering is unsupported. Reopen the embedded image from a restored source in M20. |
| Dataview, Tasks and plugin constructs | Queries, code fences and templating syntax can be data or live views in Obsidian. Files with scripts or markup may be ordinary saved work. | Preserve exact text or bytes as inert sources. Reconstruct only the owner-confirmed decisions with explicit application behaviors. Open a preserved dashboard and inspect its source without executing any query or script. |
| Unclassified and ambiguous content | A syntax detector cannot establish a note's intent or map all properties and aliases. | Include it in reconciliation as preserved or requiring owner review. No guessed relationships. Distinguish unresolved targets, readable originals and deliberate exclusions in the import report. |

## Batch order

1. **Representative pilot.** Use the private scoped source, shared-reference and embed samples. They are separate observed examples. Their public synthetic counterpart combines them into a single navigable scenario. Rehearse with the [pilot manifest](pilot.json) first.
2. **Library notes and reference material.** Once M14 can preserve originals, IDs, tags, links and exceptions, move reviewed families in independent batches. Attachment-heavy batches also require byte verification and the M20 pilot restore.
3. **Projects and multi-task notes.** Require reviewed project/status mappings and stable task identities. Leave ambiguous task rows for reconciliation. M13 dependencies are needed only for batches that rely on prerequisite behavior.
4. **Dashboards and weekly work.** Source preservation can happen early. Switch the owner's weekly planning workflow after the weekly shortlist passes its exit test. That dependency applies to this workflow alone.
