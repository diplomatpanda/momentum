# ARCHITECTURE — Recommended first implementation

This is an **opinionated starting point**, not a requirement to recreate the previous prototype's technical internals. Make decisions only where necessary for a maintainable, private first release.

## Recommendation

| Concern | Recommended | Reason |
|---|---|---|
| App | Next.js (App Router), React, TypeScript | Integrated responsive web UI and server endpoints; can deploy as Node or Docker |
| Styling | Tailwind CSS + small design-token layer | Build the approved visual system without a giant component framework |
| Persistence | PostgreSQL, accessed through Drizzle or an equivalent typed ORM | Durable, cross-device, relational data and audit history |
| Long-running work | Separate Node worker and transactional PostgreSQL queue | Recoverable asynchronous tasks with one active job |
| Delivery | Docker Compose (web, worker, db), on self-hosting hardware | Simple reproducible deployment |
| Primary client | Responsive PWA | Full mobile browser access without separate native apps |
| Access | One workspace on a trusted LAN | Any client that can reach the web service can use its Library. See ADR 0001. |
| Files | Local object/filesystem storage with metadata and regular backups | Avoid introducing object-store service until required |
| Search | PostgreSQL full-text + indexed tags/titles initially | Avoid a vector DB before real search needs emerge |
| Agent execution | Typed adapter registry + controlled local worker | Keep canonical Momentum lifecycle independent from any harness |

The web and worker use one reviewed application image. The optional OpenCode
runner uses a separate restricted container and the structured serve API.
[Next.js self-hosting](https://nextjs.org/docs/app/getting-started/deploying) ·
[OpenCode server](https://opencode.ai/docs/server/)

## Design boundaries

- Web app handles CRUD, input validation, read models, commands, and UI state. It must **not** execute untrusted shell commands or long model jobs inside HTTP requests.
- Worker processes durable jobs; connector adapter invokes an allowed tool in a **dedicated, sandboxed workspace** with explicit input, grants, resource limits, and timeout.
- Enforce future agent grants and approval decisions on the server.
- Store a task's canonical content once. The same item can be linked to projects, notes, tasks, and agent runs by identifiers.
- Agent results are immutable artifacts until reviewed; acceptance creates a reviewed link or controlled change.
- A run may resume after worker restart without duplicate effects; use idempotency keys and state transitions.
- Add stable structured events (run created, queued, started, tool requested, needs approval, finished, accepted, failed) for timeline and UI refresh.
- Keep adapter metadata immutable per attempt. Task delegation uses OpenCode Go Generalist. Historical runs and specialized workflows retain their adapter metadata.
- Calculate effective permissions as the intersection of owner grants, equipped capabilities, selected scope, adapter capabilities, and execution policy. Unsupported capabilities remain unavailable.

Library notes and managed attachments hold reviewed source evidence. The migration records each source path, occurrence and SHA-256 checksum. Review reads native text and the worker receives only the records the owner selected. See [ADR 0042](docs/adr/0042-native-source-retirement.md).

Review summaries can use a Momentum-owned public-search retrieval when Field
Glass is granted. The isolated preview service calls one fixed search endpoint
and returns a bounded text result; native OpenCode tools remain denied. A
separate bounded URL preview fetcher can be configured for any public HTTPS
host, while checking DNS addresses and each redirect before connecting. See
[ADR 0032](docs/adr/0032-review-public-web-research.md).

## Delivery approach

Start with persistent capture and reading on the trusted LAN. Add the worker and **simulated** run state machine, then enable the scoped OpenCode adapter. OpenCode supports read-only research and draft output with tools denied. Code modification, browser access, and external actions require separately verified boundaries. M6 adds on-demand Codex drafting through the workstation relay.

## Local/self-hosting caveats

- Phone and desktop clients use the private web listener. Keep PostgreSQL internal to the Compose network and credentials in private operations configuration. Remote access would require a new access decision.
- Keep auth tokens for Codex/OpenCode on the trusted runner, never in browser state, logs, or checked-in config. A ChatGPT subscription login is different from an API key and may have different automation rules; never assume credentials or model allowances are interchangeable.
- For CI automation, official Codex guidance recommends scoped credentials and avoiding API secrets in environments running untrusted repository code: https://learn.chatgpt.com/docs/non-interactive-mode
- Backup both database and file storage, document restore procedure, and test it before importing large amounts of personal data.

## M4 runner boundary

The runner is a separate service on a dedicated internal Compose network. It receives a bounded prompt and explicitly selected content snapshots. It has no Docker socket, unrelated filesystem mounts, or provider credentials. Local inference mounts the model only in the inference service. OpenCode Go uses a dedicated inference gateway that mounts the private API key and forwards text to a single documented model endpoint. Adapter health and capability checks fail closed.

## Allowed deviations

A simpler equivalent stack is acceptable if it preserves mobile UX, durable capture/search, audit history, and isolated worker execution. Document any alternative with a short ADR. Do not add Redis, Elasticsearch, a separate vector DB, Kubernetes, or an agent framework unless a demonstrated requirement forces it.

## Recurring-task boundary

A recurring task is a first-class scheduled record with a separate occurrence
history. Schedule reconciliation is idempotent and runs on Home or Recurring
Tasks page access; it creates at most one open due occurrence per series and
coalesces missed dates. Completion closes that occurrence and advances the
series' satisfaction date. It never materializes a Quest or a normal Task.
Schedules use the existing civil-time recurrence codec to preserve timezone
and daylight-saving behavior.

Legacy quest-template routines migrate to the new domain while their recurrence
records, generated Quest rows, and event history remain intact. Project-template
sequences stay in the legacy recurrence tables and planner. Due completion can
queue from a cached offline view and replays through the same server mutation
boundary with restore-generation and version checks.
