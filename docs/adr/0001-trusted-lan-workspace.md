# ADR 0001 — One workspace on the trusted LAN

Accepted for M1-01.

The owner wants to capture on a phone and reopen the same record on a desktop at home. Both clients open the existing private Unraid address directly. Anyone able to reach that address can read and change the Library. The home network is the access boundary.

The server assigns one fixed workspace key. It validates writes, including browser origin, and keeps database credentials server-side. PostgreSQL runs on the Compose network with durable storage. Gitea and Unraid administrative credentials stay in the operations environment.

The fixture gallery keeps its own in-memory data. A public listener, remote access, or account separation would require revisiting this decision. Future agent tools still require explicit server-side grants and approval for consequential actions.
