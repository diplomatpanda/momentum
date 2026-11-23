import assert from "node:assert/strict";
import {
  access,
  constants,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runProjectExportCli } from "../scripts/m20-project-export-publish.mjs";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test("owner-export image keeps the web image default and packages the bounded CLI target", async () => {
  const dockerfile = await readFile(join(repositoryRoot, "Dockerfile"), "utf8");
  const ownerTarget = dockerfile
    .split(/FROM .* AS owner-export\r?\n/)[1]
    .split(/FROM .* AS runtime\r?\n/)[0];

  assert.match(dockerfile, /FROM node:22-bookworm-slim@[^\n]+ AS dependencies/);
  assert.match(dockerfile, /FROM dependencies AS build/);
  assert.match(dockerfile, /RUN npm ci --no-audit --no-fund/);
  assert.match(dockerfile, /FROM node:22-bookworm-slim@[^\n]+ AS owner-export/);
  assert.match(
    ownerTarget,
    /apt-get install -y --no-install-recommends python3/,
  );
  assert.match(
    ownerTarget,
    /COPY --from=dependencies --chown=node:node \/app\/node_modules\/postgres \.\/node_modules\/postgres/,
  );
  assert.match(
    ownerTarget,
    /USER node\r?\nENTRYPOINT \["node", "scripts\/m20-export\.mjs"\]/,
  );
  assert.doesNotMatch(ownerTarget, /node_modules \.\/node_modules/);
  assert.doesNotMatch(ownerTarget, /npm run build/);
  assert.match(dockerfile, /FROM node:22-bookworm-slim@[^\n]+ AS runtime/);
  assert.match(dockerfile, /CMD \["node", "server\.js"\]/);
});

test("owner export fails before database or output activity without the reviewed host prerequisite", async (t) => {
  const publishSource = await readFile(
    join(repositoryRoot, "scripts", "m20-project-export-publish.mjs"),
    "utf8",
  );
  assert.match(publishSource, /ctypes\.CDLL\(None\)\.renameat2/);

  if (process.platform === "linux") {
    try {
      await access("/usr/bin/python3", constants.X_OK);
      return t.skip("host has the reviewed Python prerequisite");
    } catch {
      // This is the synthetic host case under test.
    }
  }

  const root = await mkdtemp(join(tmpdir(), "momentum-owner-export-root-"));
  const assets = await mkdtemp(join(tmpdir(), "momentum-owner-export-assets-"));
  const output = join(root, "new-export");
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://invalid.example/owner-export";
  try {
    await assert.rejects(
      runProjectExportCli([
        "--project",
        "00000000-0000-4000-8000-000000000001",
        "--export-root",
        root,
        "--out",
        output,
        "--asset-root",
        assets,
      ]),
      (error) => error?.code === "atomic_no_replace_unavailable",
    );
    assert.deepEqual(await readdir(root), []);
  } finally {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    await Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(assets, { recursive: true, force: true }),
    ]);
  }
});
