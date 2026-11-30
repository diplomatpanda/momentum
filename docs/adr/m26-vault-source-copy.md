# Preserve verified Obsidian originals in Momentum

> Historical ADR. ADR 0042 supersedes this runtime assumption: native
> Library and Review records are the day-to-day source of truth, while the
> preserved source copy is recovery and audit evidence only.

M26 maps Obsidian data to native records when the source establishes its
identity and intended workflow. Some files have unavailable attachments,
ambiguous links, or properties and plugin rules with no verified native
equivalent. The owner needs to open and recover those originals from Momentum
while keeping the Obsidian vault intact.

Host one verified, read-only source copy under the existing private asset
root. Its manifest records each acquired relative path, family, size and
SHA-256, with an optional link to an existing canonical Library record.
Content-addressed files deduplicate exact bytes. The copy retains duplicate
paths as separate catalog entries when they refer to equivalent content. The
same directory format is portable and restore verifies the full manifest
and every blob before publishing. Source publication writes into an isolated
staging directory. An interrupted copy leaves the published directory intact.

Library lists the originals by opaque ID. Text previews are bounded and
rendered as text. Downloads return the exact original bytes with attachment
headers. The preserved files never run scripts, render active HTML, fetch
embedded URLs, or become available to agents as context. Existing captured
notes, relation history, workspace records and accepted import receipts
continue to use their existing PostgreSQL profiles. Back up the source copy
separately alongside the database and managed media.

An archive entry confirms that the original file is available. Native
workflow coverage still requires the matching M8 workflow check. For example,
a preserved Tasks query retains its definition while the Obsidian plugin
continues to own its behavior.
