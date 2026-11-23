# M18-01 fixture contract

Status: accepted for the credential-free M18-01 fixture slice.

The fixture revision is `M18-01-fixture-v1`. It defines one immutable input for
each role: research, drafting, and planning. A control receives the same
companion instructions, selected source snapshots (IDs, versions, titles and
text), requested capabilities (`read_library` and `write_draft`), and expected
output schema for a role. Only the opaque Momentum run ID and harness metadata
vary between control records.

The offered evaluation protocol uses the existing worker draft budget of 120
seconds and records an explicit cancellation checkpoint at 250 milliseconds.
The hermetic test watchdog is 1 second; it is a test guard and must not be
interpreted as a provider or worker execution limit. Existing assignment limits
remain five sources and 32 KiB of serialized scope.

Each comparable report contains only allowlisted metadata and check results:
fixture revision and role, separate opaque `momentumRunId` and
`nativeSessionId`, harness/model/version, input and source checksums, source and
capability counts, timing, outcome, cancellation acknowledgement, event type
summary, artifact presence/checksum/size, usage counts (or `unknown`), coverage
kind, and pass/fail checks. Reports deliberately omit source bodies, URLs,
prompts, and artifact text. Hashes provide comparability without copying
untrusted or private content into evaluation evidence.

M18-01 tests call the existing `MockAdapter` through `HarnessAdapter` and use a
small test-only interruptible control to prove the watchdog/cancellation record.
The existing OpenCode adapter tests remain the credential-free wire-boundary
coverage; M18-01 does not add a provider, registry entry, candidate probe, or
live model call. Actual OpenCode/Codex control reliability, repeated timing,
duplicate delivery, restart, and provider qualification remain M18-02 work.

