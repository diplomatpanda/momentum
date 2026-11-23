# ADR: M17-02 local factual briefing

## Status

Accepted for M17-02 first slice.

## Decision

Hideout renders one optional, unobtrusive `Local briefing` panel from the
existing owner-scoped project continuity, checkpoint, actionable quest, and
attention selectors. It links every displayed fact to its canonical project,
quest, or run route. A pending review is omitted from the panel when the same
review is already present in the existing At camp list. A quest is omitted
from the briefing’s next action when it appears in Next quest or At camp.

Refresh calls the existing read path again. Dismiss is an explicit in-session
UI choice and does not write workspace records. This slice does not add a
provider, migration, model summary, cache, or new camp navigation control.

## Consequences

The local briefing remains truthful when no selected project or fact exists: it
shows an empty state that names the records needed to populate it. A future
model-reviewed briefing must be a separately confirmed flow with explicit
source versions and destination; it must not be inferred from this panel.
