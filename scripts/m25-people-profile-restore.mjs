import { readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import {
  peopleRecoveryRestorePlan,
  validatePeopleProfile,
} from "./m25-people-profile.mjs";

export class PeopleProfileRestoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PeopleProfileRestoreError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new PeopleProfileRestoreError(code, message);
}

/** Read only the named profile; no database or asset writes occur here. */
export async function readPeopleProfileBundle(bundlePath) {
  if (typeof bundlePath !== "string" || !isAbsolute(bundlePath))
    fail("invalid_bundle_path", "People bundle must be an absolute path");
  const root = resolve(bundlePath);
  const metadata = await stat(root).catch(() => null);
  if (!metadata) fail("missing_bundle", "People bundle does not exist");
  let payload;
  if (metadata.isDirectory()) {
    const entries = new Set(await readdir(root));
    if (entries.has("bundle.json"))
      payload = JSON.parse(await readFile(join(root, "bundle.json"), "utf8"));
    else if (entries.has("manifest.json") && entries.has("records.jsonl")) {
      const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
      const lines = (await readFile(join(root, "records.jsonl"), "utf8"))
        .split("\n").filter(Boolean).map((line) => JSON.parse(line));
      payload = { profile: manifest.profile, records: lines, recordsSha256: manifest.recordsSha256 };
    } else fail("invalid_bundle", "People bundle requires bundle.json or manifest.json and records.jsonl");
  } else payload = JSON.parse(await readFile(root, "utf8"));
  try {
    return validatePeopleProfile(payload);
  } catch (error) {
    if (error?.code) throw error;
    fail("invalid_bundle", "People bundle failed validation");
  }
}

/**
 * Validate first, then hand the caller a deterministic restore plan. The
 * caller owns the named disposable destination and transaction; this module
 * deliberately never guesses a destination or performs external writes.
 */
export async function preparePeopleProfileRestore(bundlePath) {
  const bundle = await readPeopleProfileBundle(bundlePath);
  return peopleRecoveryRestorePlan(bundle);
}

export async function runPeopleProfileRestoreCli(argv = process.argv.slice(2)) {
  const allowed = new Set(["--restore-disposable", "--bundle"]);
  let bundle;
  let restore = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!allowed.has(arg)) fail("invalid_arguments", "unrecognized People restore argument");
    if (arg === "--restore-disposable") {
      if (restore) fail("invalid_arguments", "duplicate --restore-disposable");
      restore = true;
    } else {
      if (bundle) fail("invalid_arguments", "duplicate --bundle");
      bundle = argv[++index];
      if (!bundle || bundle.startsWith("--")) fail("invalid_arguments", "--bundle requires a value");
    }
  }
  if (!restore || !bundle) fail("invalid_arguments", "use --restore-disposable --bundle <absolute-path>");
  const plan = await preparePeopleProfileRestore(bundle);
  return {
    profile: plan.profile,
    recordOrder: plan.recordOrder,
    counts: Object.fromEntries(plan.recordOrder.map((type) => [type, plan.rows.filter((row) => row.type === type).length])),
    transactionSetting: plan.transactionSetting,
  };
}

if (process.argv[1]?.endsWith("m25-people-profile-restore.mjs")) {
  runPeopleProfileRestoreCli()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(JSON.stringify({ error: error?.code ?? "people_restore_failed" }));
      process.exitCode = 1;
    });
}
