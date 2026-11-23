# ADR 0013: Versioned readable portable export

## Status

Accepted for M20-01.

## Decision

Momentum's product export uses a versioned UTF-8 JSONL bundle with a
human-readable manifest and checksum-addressed attachment bytes. The first
implementation is a synthetic-fixture exporter and validator with no database
connection. Records use explicit allowlists, stable canonical IDs, request IDs,
versions, source fields, timestamps, review history, artifact provenance and
source links. Runtime credentials, native sessions, machine paths and operator
permissions are never part of the contract.

Records are emitted in dependency order and each record has a SHA-256 digest
over canonical JSON. The raw JSONL bytes and attachment bytes are hashed
independently. Validation is fail-closed for duplicate keys, noncanonical JSON,
invalid UTF-8/BOM/line endings, unsupported nested properties, broken
references, unsafe paths, symlinks and changed checksums.

## Consequences

The bundle is inspectable by a text editor and can be compared byte-for-byte
for deterministic fixtures. Restore is deliberately deferred to M20-02, and
future M24/M26 schemas must extend this export and its round-trip fixture rather
than silently changing version 1.
