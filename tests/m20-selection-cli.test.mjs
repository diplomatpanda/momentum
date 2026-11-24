import assert from "node:assert/strict";
import { test } from "node:test";
import { runSelectedExportCli } from "../scripts/m20-export.mjs";
import { runSelectedRestoreCli } from "../scripts/m20-restore.mjs";
import {
  createDisposableDestination,
  requireRestoreSandboxCapability,
} from "../scripts/m20-disposable-destination.mjs";

test("selected export CLI rejects incomplete flags before loading a database", async () => {
  await assert.rejects(
    runSelectedExportCli(["--selection", "selection.json"]),
    /--export-root is required/,
  );
});

test("selected export CLI rejects database URLs in argv", async () => {
  await assert.rejects(
    runSelectedExportCli([
      "--selection",
      "C:\\selection.json",
      "--export-root",
      "C:\\exports",
      "--out",
      "C:\\exports\\bundle",
      "--asset-root",
      "C:\\assets",
      "--database-url",
      "postgres://user:password@example.test/db",
    ]),
    /recognized and unique/,
  );
});

test("disposable restore CLI has no DATABASE_URL fallback", async () => {
  const previous = process.env.TEST_DATABASE_URL;
  delete process.env.TEST_DATABASE_URL;
  try {
    await assert.rejects(
      runSelectedRestoreCli([
        "--restore-disposable",
        "--bundle",
        "C:\\missing-bundle",
      ]),
      /TEST_DATABASE_URL is required/,
    );
  } finally {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
  }
});

test("fixture destination requires its dedicated service sentinel", async () => {
  const previous = process.env.MOMENTUM_M20_FIXTURE_SERVICE;
  delete process.env.MOMENTUM_M20_FIXTURE_SERVICE;
  try {
    await assert.rejects(
      createDisposableDestination("momentum_m20_cli"),
      /dedicated fixture service sentinel/,
    );
  } finally {
    if (previous === undefined) delete process.env.MOMENTUM_M20_FIXTURE_SERVICE;
    else process.env.MOMENTUM_M20_FIXTURE_SERVICE = previous;
  }
});

test("restore capabilities are opaque and cannot be spoofed", () => {
  assert.throws(
    () => requireRestoreSandboxCapability({ name: "momentum_m20_fake" }),
    /factory-issued disposable sandbox/,
  );
});
