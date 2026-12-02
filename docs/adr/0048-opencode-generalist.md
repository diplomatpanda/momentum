# ADR 0048 — OpenCode Generalist and task delegation

OpenCode Go defines the Generalist agent. Momentum exposes one task assignment
flow and keeps the owner’s versioned delegation prompt, confirmed context, and
review lifecycle. The managed runner supplies the agent prompt and deny-all
tool policy.

A fresh worker heartbeat reports the Generalist description and configuration
fingerprint. Task preflight resolves the stable internal run identity, model,
permissions, and selected inputs. Confirmation re-evaluates that same scope.
The worker verifies the recorded runner configuration again before sending the
task prompt and approved evidence to the inference gateway. The provider
receives excerpts for individually approved Library items.

Existing identities, prompt overrides, grants, and historical scopes stay in
storage for review and recovery. New follow-up attempts use a fresh Generalist
review. Legacy offline starts that reached admission keep their receipts.
Unsent starts return a conflict that opens the task for online review.

Crew management and the More menu are retired. Settings is a main destination
with a link to the task delegation prompt. Review stays on tasks, Hideout, and
direct run pages.
