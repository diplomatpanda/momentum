# Momentum M1 closeout

Verified on November 21, 2026 UTC against app commit
`5951daf5e92ccff12e5923328630326a30a6452b`. The deployment configuration and
release pin are in `server_manager` at deployment commit `283f451`.

| Check | Result |
|---|---|
| Private test deployment | `momentum-stack` serves the app on the configured LAN address and exposes a loopback health port. PostgreSQL uses an internal Compose network with zero published host ports. |
| Readiness | LAN `/health` and `/ready` returned `ok`. Web and PostgreSQL were healthy and the migration container exited successfully. |
| Library workflow | Captured a unique sample link in a 393 px Chromium phone context and checked the raw input after reload. Autosaved the title, context, and tag. Found the same item in an independent desktop browser, archived it, found it with the archive filter, and restored it at the same URL. Verified the original URL, context, and tag after re-archiving the sample. |
| Backup and restore | The scripted drill verified the dump, restored it into a fresh temporary PostgreSQL database, checked the migration ledger through `0003_content_item_tags`, and matched restored Library rows to the archive. The comparison includes exact captured text, context, tags, and archive status. |
| Release tests | The deployed commit passed all 102 Playwright tests, including keyboard, axe, and five viewport widths, plus the production build and storage lifecycle test. |

The current durable workspace data lives in PostgreSQL. The verified backup
workflow runs on demand and writes a private archive on Unraid. The drill uses
a disposable database on that host.

The operator procedures are in the `server_manager` repository under
`domains/unraid/docs/momentum.md` and
`domains/unraid/docs/momentum-persistence.md`.
