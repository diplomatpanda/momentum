# ADR 0044 — Versioned editable workflow prompt catalog

Accepted for the workflow prompt catalog built on the existing 0057 quest
assignment setting.

Momentum stores one owner default per workflow and optional companion-scoped
overrides. A missing companion row inherits the owner default; selecting
“Use owner default” removes the override. Every save or restore increments the
optimistic version and records the body and action in `agent_prompt_history`.

The web preflight/admission transaction resolves the effective prompt and
copies its key, body, version, source, and companion ID into the run scope.
Queued runs therefore remain stable when a prompt is edited later. The worker
validates that snapshot against the allowlisted workflow key and variables, and
the OpenCode adapter renders the bounded context slot only after authorization.
The protected runner framing, capabilities, source checks, approvals, and
coordinator apply path remain server-owned. Prompt text cannot grant tools or
cause an external provider call by itself.

The catalog covers quest assignment, Movement Guide/Briefing/Coordinator,
imported Review answers and follow-ups, Library enrichment, and optional
owner-reviewed product-workflow previews. Existing assignment routes remain
compatible, while `/api/prompts` exposes catalog editing and history for the
Prompts screen.
