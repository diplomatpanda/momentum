# M18-02 comparable controls

This slice exercises the three M18-01 role fixtures through the existing worker
boundaries. Each role uses the same selected source snapshots, companion
instructions, goal, requested capabilities, and output-shape expectation for
Mock, OpenCode, and Codex. Database source IDs are stable synthetic UUIDs for
the control database; source text and versions remain unchanged.

The control test repeats each role/control twice and records bounded elapsed
times. Usage is `unknown` because these credential-free controls do not provide
comparable provider usage accounting. It verifies one durable artifact, the
terminal event, immutable source provenance, pending review state, cleanup
state, and separate Momentum/native session IDs for each run.

- Mock uses the existing `MockAdapter` and proves the local simulated worker
  lifecycle. Its artifact is labeled simulated by the canonical harness
  descriptor and does not claim provider execution.
- OpenCode uses the existing `OpenCodeAdapter` against a local HTTP wire
  fixture. The fixture verifies the pinned health/configuration/deny-all
  boundary, session ID, normalized harness events, and selected source payloads.
  Its report is labeled `opencode-wire`; the native payload intentionally omits
  Momentum IDs and capabilities, so it does not claim full input observation.
  It is provider-interface evidence only; no OpenCode runtime or model is used.
- Codex uses the existing `WorkstationAdapter` and workstation relay store with
  a registered synthetic native runner. The test claims only relay event,
  lease, artifact, and provenance behavior and is labeled `codex-relay`. The
  native relay payload intentionally omits Momentum IDs and capabilities, so it
  does not claim full input observation or Codex CLI execution/subscription
  access.

For every control, the stored scope and artifact provenance are checked against
the exact fixture source IDs, versions, body checksums, and complete unique
`[source N]` index set. The comparable report is checked to contain no raw
source bodies, URLs, bearer/secret-like strings, or local paths. Wire controls
intentionally omit native payload capability IDs and Momentum run IDs; their
reports keep those observations unknown and therefore do not claim full
exact-scope input parity.

Crash, timeout, cancellation, duplicate delivery, restart, malformed-output,
and permission revocation remain covered by the existing focused worker tests
with their own fixtures. M18-02 still needs repeated controls against any
approved real runtime, resource measurements, and the same evidence review
before a harness can be considered role-qualified.

