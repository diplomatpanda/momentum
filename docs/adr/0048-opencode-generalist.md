# ADR 0048 — OpenCode Generalist and task delegation

OpenCode Go defines the Generalist agent. Momentum exposes one task assignment
flow and keeps the owner’s versioned delegation prompt, confirmed context, and
review lifecycle. The managed runner supplies the agent prompt and deny-all
tool policy.

A fresh worker heartbeat reports the Generalist description and configuration
fingerprint. Task preflight resolves the stable internal run identity, model,
permissions, and attached inputs. Momentum includes available task, quest, and
project context and up to five active linked Library excerpts. The task's
original source precedes task links and project links. Review shows the exact
attached inputs and context limits. Confirmation re-evaluates that same scope.
The worker verifies the recorded runner configuration again before sending the
task prompt and approved evidence to the inference gateway. The provider
receives the excerpts approved with the assignment. Revision can include a
verified excerpt of the previous draft under the same scope checks.

Existing identities, prompt overrides, grants, and historical scopes stay in
storage for review and recovery. New follow-up attempts use a fresh Generalist
review. Legacy offline starts that reached admission keep their receipts.
Unsent starts and outdated manual context requests return a conflict that
opens the task for online review.

Crew management and the More menu are retired. Settings is a main destination
with a link to the sole editable task delegation prompt. Specialized prompt
records remain available to their workflows. Review stays on tasks, Hideout,
and direct run pages.
