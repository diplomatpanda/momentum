# 0011 — Qualifying the Cursor drafting runtime

## Decision

Keep Cursor on demand and use the existing Momentum relay, worker, and review flow. Check the sandbox helper shipped with the pinned CLI before advertising Cursor and again when starting a draft. Sign-in and the model catalog establish account access. The helper establishes whether the native sandbox can start.

Qualify a runtime without credentials first. An enabled executor checks the filesystem boundary at startup with synthetic data. A fresh process must be able to read a workspace fixture while writes and reads of a sibling synthetic profile are denied. Verify bounded egress and process cleanup separately under the restrictions used at execution time. Record the CLI version and the exact image or guest build. Repeat qualification when the runtime or its isolation settings change.

## Fallback

If the restricted Docker executor cannot initialize the sandbox, qualify a dedicated, manually started Linux VM on Unraid. Verify hardware virtualization, KVM, libvirt and capacity before provisioning. The guest must support unprivileged namespaces. Use a dedicated non-root executor identity with an ephemeral workspace, private Cursor profile and CPU, memory and process limits. Give the relay a separate identity, the enrolled machine credential and private HTTPS access to Momentum. The executor may reach provider services only through the allowlisted proxy. Enforce this at the network boundary and verify it from the executor identity before signing in.

Use the existing private Unix socket between relay and executor. Stop and drain the old relay before moving its enrollment to the guest. Mount no host shares, Docker socket or other provider profiles in the executor. Enroll the guest through Cursor's native sign-in. A private guest network alone does not enforce the egress policy.

## Deferred in November 2026

Both the pinned Docker image and its Bubblewrap candidate failed the vendor preflight with exit 2. The candidate had a root-owned Bubblewrap executable and failed to create the required namespace. The rehearsal database contains three failed Cursor attempts and one completed Codex draft. The final offline checks used no subscription allowance.

Unraid's built-in hardware check failed. The Xeon supports Intel VT-x, and Unraid exposed neither the CPU flag nor `/dev/kvm`. Resume at the HP Z840 console with **F10 → Security → System Security → Virtualization Technology (VTx)**. After saving and returning to Unraid, enable **VM Manager**, verify KVM and libvirt, and qualify the dedicated Linux guest. Once the offline checks pass, verify subscription sign-in and included allowance, then obtain authorization for one synthetic Cursor draft.

The local rehearsal can be restarted from its saved database and configuration. The private attempt receipts prevent resubmission under an earlier approval. Cursor remains unavailable in production.

## Activation and recovery

Enable Cursor for user-initiated drafting after one explicitly authorized synthetic rehearsal has produced a genuine, reviewable draft on the qualified runtime. A failed preflight keeps Cursor unavailable and consumes no subscription attempt. Stop the relay and executor to withdraw availability. Preserve completed artifacts and attempt receipts. Always-on operation remains a separate milestone.
