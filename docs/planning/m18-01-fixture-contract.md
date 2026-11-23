# M18-01 fixture contract

Status: accepted for the credential-free M18-01 fixture slice.

The fixture revision is `M18-01-fixture-v1`. It defines one immutable input for
each role: research, drafting, and planning. A control receives the same
companion instructions, selected source snapshots (IDs, versions, titles and
text), requested capabilities (`read_library` and `write_draft`), and expected
output schema for a role. The owner goal includes the schema instructions, so
they cross the same prompt boundary as the task. Only the opaque Momentum run
ID and harness metadata vary between control records.

The offered evaluation protocol uses the existing worker draft budget of 120
seconds and records an explicit cancellation checkpoint at 250 milliseconds.
The hermetic test watchdog is 1 second; it is a test guard and must not be
interpreted as a provider or worker execution limit. Existing assignment limits
remain five sources and 32 KiB of serialized scope.

Each comparable report contains only allowlisted metadata and check results:
fixture revision and role, separate opaque `momentumRunId` and
`nativeSessionId` fingerprints, canonical harness labels, bounded model/version
metadata, input and source checksums, source and capability counts, timing,
outcome, cancellation acknowledgement, event type summary, artifact
presence/checksum/size, usage counts (or `unknown`), coverage kind, and
fail-closed pass/fail checks. Reports deliberately omit source bodies, URLs,
prompts, and artifact text. Hashes provide comparability without copying
untrusted or private content into evaluation evidence. Provider labels and
metadata are allowlisted and bounded; unsupported or unsafe values are omitted.
For controls that expose the full `ExecutionInput`, the report hashes and
compares the observed goal, notes, selected snapshots, companion instructions,
and capabilities against the fixture. Mutated input fails the comparison;
checks are never asserted by the caller. Wire payload checks that omit IDs or
capabilities remain partial parity evidence.

M18-01 tests call the existing `MockAdapter` through `HarnessAdapter`, use a
small test-only interruptible control to prove the watchdog/cancellation record,
and pass all three fixtures through the existing Codex `buildDraftPrompt`
function. The Codex check is payload parity only: it proves selected snapshots,
the shared instructions, and each role's goal reach the native prompt boundary;
it does not prove a live Codex runtime, credentials, cancellation, or recovery.
Unknown event labels are counted without being emitted, invalid measurements and
usage become `unknown`, and cancellation records requested, observed,
acknowledged, and cleanup state separately.
The OpenCode adapter tests exercise all three fixtures at the credential-free
wire boundary. M18-01 does not add a provider, registry entry, candidate probe, or
live model call. Actual OpenCode/Codex control reliability, repeated timing,
duplicate delivery, restart, and provider qualification remain M18-02 work.

