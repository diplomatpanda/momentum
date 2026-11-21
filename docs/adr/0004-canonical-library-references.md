# ADR 0004 — Canonical Library references and quest conversion

Accepted for M2-02.

Project and quest reference tables connect saved Library items to destinations through foreign keys. Removing a reference leaves both originals in place. Archived items stay readable through existing references.

A converted quest stores its canonical source in a separate column. A unique source index guarantees one conversion per item even when the quest changes projects. While the item is locked, conversion checks for an existing quest before applying the active-item rule. It writes the quest and any associated project event together. Conversion keeps the Library record and its captured text intact.
