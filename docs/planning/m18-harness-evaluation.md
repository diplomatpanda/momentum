# M18 — Harness evaluation by agent role

## Outcome

Momentum can choose a harness for a bounded role using comparable evidence. OpenCode and workstation Codex remain the controls. Hermes and Octop are candidates until their actual runtime boundaries pass the same tests. A candidate may be rejected with no adapter work.

Hermes advertises execution backends, persistent memory and skills. Qualify an isolated run with bounded tools and prove that private input cannot persist into a subsequent test. Octop exposes HTTP and WebSocket interfaces. Qualify per-run isolation, scoped credentials, observable events and interruption without granting Momentum administrative access. Recheck official interfaces and pin tested versions when the evaluation begins. [Hermes documentation](https://hermes-agent.nousresearch.com/docs) · [Octop API overview](https://docs.octop.cloud/en/api/overview)

## Reviewable slices

1. **M18-01 evaluation fixture.** Define three synthetic tasks for research, drafting, and planning. Give every harness identical companion instructions, selected source snapshots, requested capability set, timeout, cancellation point, and output schema. Capture native session IDs separately from Momentum run IDs. Record model and version metadata without secrets or personal content.
2. **M18-02 controls.** Run the fixture suite through MockAdapter, OpenCode, and the on-demand Codex relay. Verify event normalization, artifact persistence, source provenance, cancellation, duplicate delivery, timeout, worker restart, and permission revocation. Establish repeatable timing and resource measurements with a fixed fixture.
3. **M18-03 candidate qualification.** Build isolated Hermes and Octop probes only after M18-01 and M18-02 pass. Verify authentication storage, bounded execution, event streaming, cancellation, scoped source access, network and filesystem restrictions, and cleanup. Keep each probe disabled by default. Do not install a production adapter until the evidence review approves a role-specific capability descriptor.

## Decision record

Isolation, permissions, genuine events, cancellation and duplicate-safe recovery are pass/fail gates. Any failure makes the candidate ineligible for that role. Grade eligible research runs on source coverage and factual accuracy, drafts on meeting the brief and avoiding invented facts, and plans on respecting prerequisites and giving an actionable first step. Publish the checklist before running the fixtures. Report the fraction of checks passed across repeated runs, model and version, elapsed times, observed usage or “unknown”, and operator steps to configure and recover. Keep the model and prompt fixed where supported and identify model differences in the comparison. Record the recommendation per role and the fixture revision in an ADR. Enabling a qualified adapter is a separate reviewed implementation.

## Acceptance and first PR

The first PR is M18-01 and the shared fixture contract. It passes without provider credentials and proves that all controls consume the same input and produce comparable redacted records. M18 exits when each candidate has a role matrix, reproducible evidence, and a role-specific decision to qualify, defer for missing evidence, or reject. Live paid-model tests remain opt-in and separate from CI.

## Fixture evaluation closeout

The shared fixture revision `M18-01-fixture-v1` compares three tasks across
MockAdapter, the OpenCode wire fixture, and the Codex relay fixture. The control
checks repeat each role twice and verify source provenance, artifact persistence,
event normalization, and separate native session IDs. Provider usage is unknown.
Elapsed fixture times do not establish candidate runtime performance.

The credential-free probe at `51eacb6` passed 57 of 57 lifecycle assertions
for each candidate, and the four candidate-probe tests passed. The report's
SHA-256 is
`c58adc11a11a07a13a8f1189fe25d34b585d5530d8e7e38295da4a67401ac8e1`.
Rebuild and run `node scripts/m18-candidate-probe.mjs` to reproduce the role
decisions with local artifact availability reported separately.

| Role | Hermes | Octop |
| --- | --- | --- |
| Research | Defer runtime qualification | Defer runtime qualification |
| Drafting | Defer runtime qualification | Defer runtime qualification |
| Planning | Defer runtime qualification | Defer runtime qualification |

Both candidate runtimes still need the pinned artifact, an isolated sandbox,
and observed lifecycle and source-isolation evidence before quality scoring
or an enablement decision. The
[qualification record](m18-03-candidate-qualification.md) records the artifact
staging attempts, and [ADR 0022](../adr/0022-m18-candidate-probe-boundary.md)
defines the review boundary.
