# Inventory an Obsidian snapshot

Use this local Node 22 tool to count and classify source files before choosing a migration batch. It reads files as data. Markdown features are lexical indicators and queries remain inert.

## Prepare a stable input

Choose a private destination outside the vault, repository and sync folders. Copy regular visible files from the selected vault, keeping their relative names and bytes. Skip symbolic links, junctions, special files, plugin settings, trash, dependency directories and caches. Record aggregate exclusion counts at acquisition time if those entries will be absent from the copy. Keep the snapshot time, source-relative manifest, per-file SHA-256 and tool commit in the private evidence folder.

Compare the visible file listing and checksums with the original after copying. If the source changed, repeat acquisition. The CLI takes an existing snapshot. The operator owns acquisition and access to the private folder.

## Run and verify

Use absolute local paths for the three arguments. Put the two output files in existing directories outside the snapshot. The private report contains source names, link targets and hashes. Review the aggregate report before sharing it.

```sh
node scripts/vault/inventory.mjs --snapshot "$SNAPSHOT" --private-output "$EVIDENCE/private-1.json" --portable-output "$EVIDENCE/aggregate-1.json"
node scripts/vault/inventory.mjs --snapshot "$SNAPSHOT" --private-output "$EVIDENCE/private-2.json" --portable-output "$EVIDENCE/aggregate-2.json"
node --test tests/vault-inventory.test.mjs
```

Compare both aggregate reports, the two private fingerprints and the file manifest against the acquisition checksums. Check unreadable files and Markdown coverage separately. Matching runs can reproduce the same exclusion or parse failure. Preserve the source bytes for any syntax or file that needs later review.

An inventory can count a query, tag or checkbox in a file. Understanding why the owner used a dashboard also requires tracing its source and confirming the decision it supported.
