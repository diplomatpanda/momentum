# ARCHITECTURE — Recommended first implementation

This is an **opinionated starting point**, not a requirement to recreate the previous prototype's technical internals. Make decisions only where necessary for a maintainable, private first release.

## Recommendation

| Concern | Recommended | Reason |
|---|---|---|
| App | Next.js (App Router), React, TypeScript | Integrated responsive web UI and server endpoints; can deploy as Node or Docker |
| Styling | Tailwind CSS + small design-token layer | Build the approved visual system without a giant component framework |
| Persistence | PostgreSQL, accessed through Drizzle or an equivalent typed ORM | Durable, cross-device, relational data and audit history |
| Long-running work | Separate Node worker with `pg-boss` job queue | Recoverable asynchronous tasks; no Redis initially |
| Delivery | Docker Compose (web, worker, db), on self-hosting hardware | Simple reproducible deployment |
| Primary client | Responsive PWA | Full mobile browser access without separate native apps |
| Access | One workspace on a trusted LAN | Any client that can reach the web service can use its Library. See ADR 0001. |
| Files | Local object/filesystem storage with metadata and regular backups | Avoid introducing object-store service until required |
| Search | PostgreSQL full-text + indexed tags/titles initially | Avoid a vector DB before real search needs emerge |
| Agent execution | Adapter interface + controlled local worker | Avoid tying core task model to Codex, OpenCode, or any single provider |

This choice is consistent with official support for self-hosted Next.js, PostgreSQL-backed `pg-boss`, Codex noninteractive `exec`, and OpenCode noninteractive `run`. Confirm current CLI flags during adapter implementation. Sources: https://nextjs.org/docs/app/getting-started/deploying ; https://pgboss.io/introduction ; https://learn.chatgpt.com/docs/non-interactive-mode ; https://opencode.ai/docs/cli/commands

## Design boundaries

- Web app handles CRUD, input validation, read models, commands, and UI state. It must **not** execute untrusted shell commands or long model jobs inside HTTP requests.
- Worker processes durable jobs; connector adapter invokes an allowed tool in a **dedicated, sandboxed workspace** with explicit input, grants, resource limits, and timeout.
- Enforce future agent grants and approval decisions on the server.
- Store a task's canonical content once. The same item can be linked to projects, notes, tasks, and agent runs by identifiers.
- Agent results are immutable artifacts until reviewed; acceptance creates a reviewed link or controlled change.
- A run may resume after worker restart without duplicate effects; use idempotency keys and state transitions.
- Add stable structured events (run created, queued, started, tool requested, needs approval, finished, accepted, failed) for timeline and UI refresh.

## Delivery approach

Start with persistent capture and reading on the trusted LAN. Add worker and **simulated** run state machine next. Only then enable a real, tightly scoped OpenCode or Codex adapter. First real adapter should support a read-only research/draft task; code modification requires an isolated workspace and explicit review of diffs.

## Local/self-hosting caveats

- Phone and desktop clients use the private web listener. Keep PostgreSQL internal to the Compose network and credentials in private operations configuration. Remote access would require a new access decision.
- Keep auth tokens for Codex/OpenCode on the trusted runner, never in browser state, logs, or checked-in config. A ChatGPT subscription login is different from an API key and may have different automation rules; never assume credentials or model allowances are interchangeable.
- For CI automation, official Codex guidance recommends scoped credentials and avoiding API secrets in environments running untrusted repository code: https://learn.chatgpt.com/docs/non-interactive-mode
- Backup both database and file storage, document restore procedure, and test it before importing large amounts of personal data.

## Allowed deviations

A simpler equivalent stack is acceptable if it preserves mobile UX, durable capture/search, audit history, and isolated worker execution. Document any alternative with a short ADR. Do not add Redis, Elasticsearch, a separate vector DB, Kubernetes, or an agent framework unless a demonstrated requirement forces it.
