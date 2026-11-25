import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runVaultImport } from "../scripts/vault/import.mjs";
import {
  createSplitPilotFixture,
  sha256,
} from "./split-vault-pilot-fixture.mjs";

for (const kind of ["project-and-task", "media"]) {
  test(`split ${kind} approval pins the exact reviewed sources and occurrence`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "momentum-split-preview-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const {
      source,
      snapshot,
      approval,
      manifest,
      manifestChecksum,
      acquisitionFile,
    } = await createSplitPilotFixture(root, kind);
    const preview = (...args) =>
      runVaultImport(["preview", ...args, "--acquisition", acquisitionFile]);
    const plan = await preview(...source);
    assert.deepEqual(await preview(...source), plan);
    assert.equal(plan.manifestChecksum, manifestChecksum);
    assert.equal(plan.unresolved, kind === "project-and-task" ? 1 : 0);
    assert.deepEqual(
      plan.counts,
      kind === "project-and-task"
        ? { projects: 1, quests: 1, notes: 2, links: 1, attachments: 0 }
        : { projects: 0, quests: 0, notes: 1, links: 0, attachments: 1 },
    );

    const change = async (updated) => {
      const bytes = JSON.stringify(updated);
      await writeFile(manifest, bytes);
      return [...source.slice(0, -1), sha256(bytes)];
    };
    const differentSelection = structuredClone(approval);
    if (kind === "project-and-task")
      differentSelection.selection.quests[0].authoredLinkLocator = "line:4:26";
    else differentSelection.selection.attachment.displayWidthPx = 220;
    const changed = await change(differentSelection);
    await assert.rejects(preview(...source), /manifest has changed/);
    await assert.rejects(preview(...changed), /split-preview-mismatch/);
    if (kind === "media") {
      const wrongType = structuredClone(approval);
      wrongType.selection.attachment.mediaType = "image/jpeg";
      await assert.rejects(
        preview(...(await change(wrongType))),
        /attachment-media-type/,
      );
    }
    await assert.rejects(
      preview(
        ...(await change({
          ...approval,
          acquisitionFingerprint: "f".repeat(64),
        })),
      ),
      /split-acquisition-mismatch/,
    );
    await assert.rejects(
      preview(
        ...(await change({ ...approval, repeatDryRunSha256: "f".repeat(64) })),
      ),
      /split-preview-mismatch/,
    );
    await change(approval);
    await appendFile(
      join(snapshot, approval.sources[0].path),
      "Source changed.",
    );
    await assert.rejects(preview(...source), /size|length|checksum/);
  });
}
