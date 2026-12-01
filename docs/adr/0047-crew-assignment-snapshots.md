# ADR 0047 — Crew profiles and confirmed assignment scope

Crew profiles keep their existing agent IDs, runner settings, grants, and run
history. A profile pins each equipped catalog asset to a version. Editing a
catalog entry publishes a new version for future selections. Task delegation
uses the existing workflow prompt catalog and companion override history.

Assignment preflight reads the task, selected parent records, linked Library
sources, and approved asset versions. Start repeats preflight and requires the
same fingerprint before queueing. A run retains the confirmed inputs. Retry
and revision take a fresh snapshot after owner review. Legacy runs can omit
the Crew loadout and parent context.

Instructions, rules, Markdown skills, and text command templates are passed
as Crew configuration. Notes, project summaries, and tool results are
evidence. The user message keeps the owner-controlled workflow prompt and
structured context together. Text assets carry no additional permissions.

The OpenCode image installs a reviewed search plugin in its private sandbox.
Momentum opens a deny-all session. A confirmed task assignment can then allow
one exact read tool, which searches the Library snapshots for that session in
memory. No general workspace credentials or file access are passed to the
runner. A run still needs the draft and Library grants, and authorization is
rechecked during execution. Run events and artifacts follow the existing
review lifecycle.

The OpenCode Go gateway keeps the provider key in its own process. The worker
binds a reviewed tool run's native session ID on the internal runner network
for at most two minutes. The gateway allows only the fixed search schema and
bounded matching tool history on that session. The model receives search
excerpts as evidence. Hosted tool mode stays disabled until a synthetic smoke
check qualifies the configured account and model.
