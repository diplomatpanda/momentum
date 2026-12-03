# Workspace assistant uses reviewed Momentum writes

The header assistant resolves the current route on the server. The browser sends
the owner's message and a short transcript. PostgreSQL holds the resolved
context and turn while the existing isolated worker contacts the pinned
OpenCode Generalist. Chat sessions use the existing deny-all runner policy.

OpenCode returns a reply plus an optional typed task proposal through Momentum's
assistant contract. The browser can display the reply and proposed tasks.
Applying a proposal requires a separate same-origin request from the owner.
Momentum checks the stored proposal, the workspace restore generation, and the
current destination versions before creating any tasks. Task creation and the
approval receipt commit in one transaction. Replaying an approval returns the
existing receipt.

The initial write operation creates up to ten tasks in the project or quest
shown on the current page. Other routes supply bounded read context. Managed
PostgreSQL backups can contain recent turns. The restore generation fences
restored turns from being processed or applied. Portable exports omit this
operational queue.
