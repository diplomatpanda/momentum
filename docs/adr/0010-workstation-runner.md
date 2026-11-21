# 0010 — On-demand workstation execution

## Decision

Use Docker Desktop on the workstation for on-demand Codex and Cursor.
The runner connects outbound over Momentum's private HTTPS listener.
Momentum's worker continues to own assignment, authorization, lifecycle,
artifacts, and reviews. Each adapter reads the documented native event
stream and reports only the fields Momentum needs.

The relay has its own machine credential. Browser access to the single-user
workspace still uses the trusted LAN. Each provider executor has its own
sign-in profile and private Unix socket to the relay. The executor's Docker
network reaches verified vendor hosts through a restricted HTTPS proxy.
Enroll each profile through the provider's native sign-in flow.

## Activation

Each adapter needs proof of the exact model and subscription usage path,
denied tools and unrelated context, bounded runtime, and confirmed
cancellation. A disconnected, unverified, or changed runtime is unavailable.
Start with selected Library text and draft artifacts.

A durable execution fence binds a dispatch to one Momentum attempt.
Lease loss interrupts local work. An uncertain interruption blocks further
execution until the runner confirms cleanup. Fresh attempts start fresh native
sessions and link back to the preserved Momentum history.

## Consequences

The PC needs to be awake and the runner needs to be started for availability.
The browser and Unraid database do not need a copy of either vendor login.
M7 owns always-on deployment, headless reauthentication, and reboot recovery.
