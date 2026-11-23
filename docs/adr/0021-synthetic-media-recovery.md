# ADR 0021: Synthetic media recovery boundary

## Status

Accepted for the M20/M24 synthetic recovery slice.

## Decision

Media-enabled portable records extend the existing attachment envelope with
M24 source metadata: opaque source key, normalized relative reference, source
and detected media types, checksum/byte size, gallery position and caption.
Repeated references are retained as separate records when their source keys
and positions differ; one checksum-addressed blob is provisioned for shared
bytes.

Disposable restore accepts an explicit private asset-root path only for the
factory-attested `momentum_m20_` database. Bundle bytes are fully validated
before any database reference is inserted. Unpublished bytes use the protected
M24-compatible `.staging/.asset-<checksum>-<uuid>.tmp` pattern on the same
volume, and are atomically published at
`<root>/<first-two-checksum>/<checksum>`. The published blob ledger row and
ordered attachment rows are then inserted in one transaction. Equal replay
reuses and verifies the immutable file. A changed or tampered file fails before
the transaction, leaving the database reference set unchanged.

Legacy attachment records remain validated and reported as pending. This slice
does not read vault paths, use production restore capability, fall back to
`MOMENTUM_ASSET_ROOT`, add migrations, or broaden the attachment API.

## Consequences

The synthetic fixture proves ordered captions, source references, intentional
duplicates and shared checksums without personal inputs. Asset files can remain
orphaned after a later transaction failure; the existing M24 classifier owns
their safe classification and no cleanup is attempted here.
