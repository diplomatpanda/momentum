# 0011 — Qualifying the Cursor drafting runtime

## Decision

Keep Cursor on demand and use the existing Momentum relay, worker, and review flow. Check the sandbox helper shipped with the pinned CLI before advertising Cursor and again when starting a draft. Sign-in and the model catalog establish account access. The helper establishes whether the native sandbox can start.

Qualify a runtime without credentials first. An enabled executor checks the filesystem boundary at startup with synthetic data. A fresh process must be able to read a workspace fixture while writes and reads of a sibling synthetic profile are denied. Verify bounded egress and process cleanup separately under the restrictions used at execution time. Record the CLI version and the exact image or guest build. Repeat qualification when the runtime or its isolation settings change.

## Fallback

If the restricted Docker executor cannot initialize the sandbox, qualify a dedicated, manually started Linux VM on Unraid. Verify hardware virtualization, KVM, libvirt and capacity before provisioning. The guest must support unprivileged namespaces. Use a dedicated non-root executor identity with an ephemeral workspace, private Cursor profile and CPU, memory and process limits. Give the relay a separate identity, the enrolled machine credential and private HTTPS access to Momentum. The executor may reach provider services only through the allowlisted proxy. Enforce this at the network boundary and verify it from the executor identity before signing in.

Use the existing private Unix socket between relay and executor. Stop and drain the old relay before moving its enrollment to the guest. Mount no host shares, Docker socket or other provider profiles in the executor. Enroll the guest through Cursor's native sign-in. A private guest network alone does not enforce the egress policy.

The November 2026 rehearsal failed the vendor preflight with exit 2 on both the pinned Docker image and its Bubblewrap candidate. The latter contained a root-owned executable but could not create the required namespace. The candidate was rejected before sign-in. The Unraid host exposed no KVM device or hardware virtualization flag and its VM Manager was disabled. The guest and production enrollment are pending.

## Activation and recovery

Enable Cursor for user-initiated drafting after one explicitly authorized synthetic rehearsal has produced a genuine, reviewable draft on the qualified runtime. A failed preflight keeps Cursor unavailable and consumes no subscription attempt. Stop the relay and executor to withdraw availability. Preserve completed artifacts and attempt receipts. Always-on operation remains a separate milestone.
