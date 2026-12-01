import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workspaceMaintenanceActive } from "../lib/workspace-maintenance.ts";

test("the host maintenance marker keeps workspace access closed until ready", async () => {
  const root = await mkdtemp(join(tmpdir(), "momentum-maintenance-"));
  const directory = join(root, "state");
  const marker = join(directory, "restore-state.json");
  try {
    assert.equal(await workspaceMaintenanceActive(root), false);
    await mkdir(directory);
    for (const status of ["restoring", "backing_up", "unknown", "ready"]) {
      await writeFile(marker, JSON.stringify({ status }));
      assert.equal(await workspaceMaintenanceActive(root), status !== "ready");
    }
    await writeFile(marker, "{");
    assert.equal(await workspaceMaintenanceActive(root), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
