#!/usr/bin/env node

/**
 * M6-01 synthetic performance benchmark.
 *
 * The default mode creates a disposable PostgreSQL database, runs migrations,
 * starts the already-built web app on loopback, seeds synthetic rows, and
 * records aggregate timings only. It never prints request bodies, URLs from
 * the fixture data, IDs, or connection strings.
 *
 * An explicit --skip-seed run can measure an isolated rehearsal server (for
 * example through a loopback SSH tunnel). Non-loopback targets require both
 * --allow-private and MOMENTUM_BENCHMARK_REHEARSAL=1.
 */

import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import postgres from "postgres";

const execute = promisify(execFile);
const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const PREFIX = "M6BENCH";
const FIXTURE_EPOCH = "2026-01-01T00:00:00.000Z";

export function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return round(sorted[lower]);
  return round(
    sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower),
  );
}

export function summarize(samples, errors = 0) {
  return {
    count: samples.length,
    errors,
    p50Ms: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
    p99Ms: percentile(samples, 0.99),
    minMs: samples.length ? round(Math.min(...samples)) : null,
    maxMs: samples.length ? round(Math.max(...samples)) : null,
  };
}

export function assertSafeBenchmarkDatabase(raw, { rehearsal = false } = {}) {
  if (!raw?.trim())
    throw new Error("A disposable TEST_DATABASE_URL is required when seeding.");
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  const knownRehearsalHost = rehearsal && host === "database";
  if (
    !knownRehearsalHost &&
    !(host === "localhost" || host === "127.0.0.1" || host === "::1")
  )
    throw new Error(
      "Benchmark seeding only permits a loopback PostgreSQL host.",
    );
  const database = decodeURIComponent(
    url.pathname.replace(/^\//, ""),
  ).toLowerCase();
  if (
    ["momentum", "production", "prod", "main"].includes(database) ||
    (knownRehearsalHost && database !== "momentum_perf")
  )
    throw new Error(
      "Use a disposable PostgreSQL database, not a production database.",
    );
  return url;
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function uuid() {
  return randomUUID();
}

function parseArgs(argv) {
  const result = {
    sizes: [1000, 10000, 50000],
    baseUrl: process.env.MOMENTUM_BENCHMARK_BASE_URL || "",
    output:
      process.env.MOMENTUM_BENCHMARK_OUTPUT ||
      "output/performance/m6-baseline.json",
    skipSeed: false,
    allowPrivate: false,
    rehearsalDb: false,
    skipBrowser: false,
    browserOnly: false,
    commit: process.env.MOMENTUM_BENCHMARK_COMMIT || "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--sizes") result.sizes = argv[++i].split(",").map(Number);
    else if (arg === "--base-url") result.baseUrl = argv[++i];
    else if (arg === "--output") result.output = argv[++i];
    else if (arg === "--skip-seed") result.skipSeed = true;
    else if (arg === "--allow-private") result.allowPrivate = true;
    else if (arg === "--use-rehearsal-db") result.rehearsalDb = true;
    else if (arg === "--skip-browser") result.skipBrowser = true;
    else if (arg === "--browser-only") result.browserOnly = true;
    else if (arg === "--commit") result.commit = argv[++i];
    else if (arg === "--help") return { help: true };
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (
    !result.sizes.length ||
    result.sizes.some(
      (size) => !Number.isInteger(size) || size < 1 || size > 50000,
    )
  )
    throw new Error("--sizes must contain integers from 1 through 50000.");
  return result;
}

function printHelp() {
  console.log(
    `M6-01 synthetic benchmark\n\nUsage:\n  node scripts/perf/benchmark.mjs [options]\n\nOptions:\n  --sizes 1000,10000,50000  Dataset sizes (default: all three)\n  --base-url URL             Existing loopback web server\n  --skip-seed                Measure an already-seeded rehearsal only\n  --use-rehearsal-db         Seed/clean the explicitly gated momentum_perf DB\n  --skip-browser             Omit page timing inside a web image\n  --browser-only             Read-only health/page/search timing; no captures\n  --commit SHA                Explicit 40-character source commit for images\n  --allow-private            Permit a deliberately selected private rehearsal URL\n  --output PATH              Aggregate JSON output path\n\nSeeding requires TEST_DATABASE_URL pointing at a loopback PostgreSQL admin database.`,
  );
}

function isLoopback(hostname) {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function validateBase(raw, allowPrivate) {
  const url = new URL(raw);
  if (!isLoopback(url.hostname)) {
    if (!allowPrivate || process.env.MOMENTUM_BENCHMARK_REHEARSAL !== "1")
      throw new Error(
        "Non-loopback targets require --allow-private and MOMENTUM_BENCHMARK_REHEARSAL=1.",
      );
  }
  return url.origin;
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  return port;
}

async function waitForHealth(base, child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null)
      throw new Error("Web process exited before the benchmark started.");
    const response = await fetch(`${base}/health`).catch(() => null);
    if (response?.ok) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error("Web process did not become healthy within 12 seconds.");
}

async function createDatabase(adminUrl) {
  const name = `momentum_bench_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const target = new URL(adminUrl.href);
  target.pathname = `/${name}`;
  const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  await admin.end({ timeout: 5 });
  return { name, url: target.href };
}

async function dropDatabase(adminUrl, name) {
  const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end({ timeout: 5 });
}

async function migrate(databaseUrl) {
  await execute(process.execPath, ["scripts/migrate.mjs"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    windowsHide: true,
  });
}

function literal(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function seed(sql, size) {
  await sql`DELETE FROM content_items WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM quests WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM projects WHERE name LIKE ${PREFIX + "%"}`;
  const now = FIXTURE_EPOCH;
  for (let start = 0; start < size; start += 1000) {
    const rows = [];
    for (
      let offset = start;
      offset < Math.min(start + 1000, size);
      offset += 1
    ) {
      const id = uuid();
      const requestId = uuid();
      const isLink = offset % 4 === 0;
      const archived = offset % 10 === 0;
      const title = `${PREFIX} ${offset} ${isLink ? "source" : "note"}`;
      const body =
        `${title} synthetic body with searchable research text and a stable tag.` +
        " lorem ipsum ".repeat(offset % 8);
      const url = isLink ? `https://example.invalid/benchmark/${offset}` : null;
      const tags = offset % 5 === 0 ? "{research,benchmark}" : "{benchmark}";
      rows.push(
        `(${literal(id)},${literal(requestId)},${literal(isLink ? "Link" : "Note")},${literal(title)},${literal(body)},${url ? literal(url) : "NULL"},${literal("Synthetic benchmark context")},${literal(tags)},${literal(archived ? "archived" : "active")},${literal(now)},${archived ? literal(now) : "NULL"},${literal(now)},${literal(now)},1)`,
      );
    }
    await sql.unsafe(
      `INSERT INTO content_items (id,request_id,kind,title,body,original_url,user_comment,tags,status,captured_at,archived_at,created_at,updated_at,version) VALUES ${rows.join(",")}`,
    );
  }
  const agentId = "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01";
  await sql`UPDATE agents SET enabled=true, version=1 WHERE id=${agentId}`;
  await sql`INSERT INTO agent_grants(agent_id, capability_id, enabled) VALUES (${agentId},'write_draft',true),(${agentId},'read_library',true) ON CONFLICT (agent_id,capability_id) DO UPDATE SET enabled=true`;
  await sql`INSERT INTO worker_heartbeat(id,status,harnesses,checked_at) VALUES (1,'idle',${JSON.stringify([{ id: "mock", name: "Local simulation", simulated: true, available: true, capabilities: ["read_library", "write_draft"], features: { continuation: false, toolApprovals: false, simulatedApproval: true } }])}::text::jsonb,now()) ON CONFLICT (id) DO UPDATE SET status='idle',harnesses=EXCLUDED.harnesses,checked_at=now()`;
  await sql`VACUUM (ANALYZE) content_items`;
  return agentId;
}

async function createAssignmentFixtures(sql, count, agentId) {
  const fixtures = [];
  const now = FIXTURE_EPOCH;
  for (let i = 0; i < count; i += 1) {
    const projectId = uuid();
    const questId = uuid();
    await sql.unsafe(
      `INSERT INTO projects(id,request_id,name,description,state,created_at,updated_at,version) VALUES (${literal(projectId)},${literal(uuid())},${literal(`${PREFIX} project ${i}`)},'', 'active', ${literal(now)},${literal(now)},1)`,
    );
    await sql.unsafe(
      `INSERT INTO quests(id,request_id,project_id,title,notes,status,created_at,updated_at,version) VALUES (${literal(questId)},${literal(uuid())},${literal(projectId)},${literal(`${PREFIX} quest ${i}`)},'Synthetic assignment','ready',${literal(now)},${literal(now)},1)`,
    );
    fixtures.push({ questId, agentId });
  }
  return fixtures;
}

async function measure(label, fn, count = 1) {
  const samples = [];
  let errors = 0;
  for (let i = 0; i < count; i += 1) {
    const started = performance.now();
    try {
      await fn(i);
      samples.push(performance.now() - started);
    } catch {
      errors += 1;
    }
  }
  return { label, ...summarize(samples, errors) };
}

export async function request(base, path, init) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  await response.arrayBuffer();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

async function measureDatabase(sql) {
  const queries = [];
  queries.push(
    await measure(
      "db-count-active",
      () => sql`SELECT count(*) FROM content_items WHERE status='active'`,
      20,
    ),
  );
  queries.push(
    await measure(
      "db-search-title",
      () =>
        sql`SELECT id FROM content_items WHERE status='active' AND title ILIKE ${"%" + PREFIX + " 7%"} ORDER BY updated_at DESC LIMIT 11`,
      20,
    ),
  );
  queries.push(
    await measure(
      "db-search-body",
      () =>
        sql`SELECT id FROM content_items WHERE status='active' AND body ILIKE '%searchable research%' ORDER BY updated_at DESC LIMIT 11`,
      20,
    ),
  );
  queries.push(
    await measure(
      "db-search-tag",
      () =>
        sql`SELECT id FROM content_items WHERE status='active' AND tags @> ARRAY['research']::text[] ORDER BY updated_at DESC LIMIT 11`,
      20,
    ),
  );
  return queries;
}

async function measureApi(
  base,
  size,
  sql,
  agentId,
  { skipBrowser = false, browserOnly = false } = {},
) {
  const endpoints = [];
  endpoints.push(await measure("health", () => request(base, "/health"), 20));
  endpoints.push(await measure("ready", () => request(base, "/ready"), 20));
  if (!skipBrowser) {
    endpoints.push(await measure("page-hideout", () => request(base, "/"), 10));
    endpoints.push(
      await measure("page-library", () => request(base, "/library"), 10),
    );
  }
  const searchQueries = [
    `${PREFIX} 7`,
    "https://example.invalid/benchmark/4",
    "searchable research",
    PREFIX,
    "",
  ];
  for (const query of searchQueries) {
    endpoints.push(
      await measure(
        `search-${query ? "term" : "empty"}`,
        () =>
          request(
            base,
            `/api/search?q=${encodeURIComponent(query)}&includeArchived=true`,
          ),
        20,
      ),
    );
  }
  if (browserOnly)
    return {
      endpoints,
      worker: { skipped: true, reason: "--browser-only read-only mode" },
    };
  const capture = await measure(
    "capture",
    async (index) => {
      const requestId = uuid();
      await request(base, "/api/library", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({
          requestId,
          text: `${PREFIX} capture ${size}-${index}`,
          context: "M6 benchmark",
        }),
      });
      if (index % 10 === 0)
        await request(base, "/api/library", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({
            requestId,
            text: `${PREFIX} capture ${size}-${index}`,
            context: "M6 benchmark",
          }),
        });
    },
    100,
  );
  endpoints.push(capture);
  if (!sql)
    return {
      endpoints,
      worker: { skipped: true, reason: "--skip-seed rehearsal mode" },
    };
  // Exercise the full waiting capacity without mixing expected 429s into timing.
  const fixtures = await createAssignmentFixtures(sql, 8, agentId);
  endpoints.push(
    await measure(
      "assignment",
      async (index) => {
        const fixture = fixtures[index];
        const requestId = uuid();
        await request(base, `/api/quests/${fixture.questId}/runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({
            requestId,
            questVersion: 1,
            agentId,
            agentVersion: 1,
            harnessId: "mock",
            goal: `${PREFIX}: produce a short synthetic research draft.`,
            includeQuestNotes: true,
            items: [],
            capabilityIds: ["write_draft"],
            scenario: "draft",
          }),
        });
        if (index % 10 === 0)
          await request(base, `/api/quests/${fixture.questId}/runs`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: base },
            body: JSON.stringify({
              requestId,
              questVersion: 1,
              agentId,
              agentVersion: 1,
              harnessId: "mock",
              goal: `${PREFIX}: produce a short synthetic research draft.`,
              includeQuestNotes: true,
              items: [],
              capabilityIds: ["write_draft"],
              scenario: "draft",
            }),
          });
      },
      fixtures.length,
    ),
  );
  return { endpoints, workerFixtures: fixtures.length };
}

async function measureWorker(databaseUrl, sql) {
  const moduleUrl = new URL(
    "../../worker-dist/worker/engine.js",
    import.meta.url,
  );
  try {
    const { createWorker } = await import(moduleUrl.href);
    const worker = createWorker(databaseUrl);
    const samples = [];
    let processed = 0;
    const deadline = performance.now() + 60_000;
    try {
      while (performance.now() < deadline && (await pendingAssignments(sql))) {
        const started = performance.now();
        const result = await worker.runOnce();
        if (result.processed) {
          processed += 1;
          samples.push(performance.now() - started);
        } else {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
        }
      }
    } finally {
      await worker.sql.end({ timeout: 5 });
    }
    return { processed, ...summarize(samples), ...(await workerOutcomes(sql)) };
  } catch {
    return { skipped: true, reason: "worker measurement unavailable" };
  }
}

async function pendingAssignments(sql) {
  const [{ pending }] =
    await sql`SELECT count(*)::int AS pending FROM agent_runs r JOIN quests q ON q.id=r.quest_id WHERE q.title LIKE ${PREFIX + "%"} AND r.status IN ('queued','running')`;
  return pending;
}

async function workerOutcomes(sql) {
  const rows = await sql`
    SELECT r.status, EXTRACT(EPOCH FROM (r.started_at-r.created_at)) * 1000 AS wait_ms
    FROM agent_runs r JOIN quests q ON q.id=r.quest_id
    WHERE q.title LIKE ${PREFIX + "%"} ORDER BY r.created_at,r.id
  `;
  const waits = rows
    .filter(({ wait_ms }) => wait_ms != null)
    .map(({ wait_ms }) => Number(wait_ms));
  return {
    completed: rows.filter(({ status }) => status === "completed").length,
    remaining: await pendingAssignments(sql),
    idlePickupMs: rows[0]?.wait_ms == null ? null : Number(rows[0].wait_ms),
    backloggedQueueWait: summarize(waits.slice(1)),
  };
}

async function observeRehearsalWorker(sql) {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (!(await pendingAssignments(sql))) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  return { externalWorker: true, ...(await workerOutcomes(sql)) };
}

async function cleanRehearsal(sql) {
  await sql`DELETE FROM content_items WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM quests WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM projects WHERE name LIKE ${PREFIX + "%"}`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return printHelp();
  if ((options.skipSeed || options.browserOnly) && !options.baseUrl)
    throw new Error(
      "--skip-seed and --browser-only require --base-url for an already-running rehearsal.",
    );
  const baseRequested =
    options.baseUrl || `http://127.0.0.1:${await freePort()}`;
  const base = validateBase(baseRequested, options.allowPrivate);
  let databaseUrl = "";
  let databaseName = "";
  let adminUrl;
  let sql;
  let child;
  const rehearsal = options.rehearsalDb;
  try {
    if (rehearsal && options.skipSeed)
      throw new Error("--use-rehearsal-db and --skip-seed cannot be combined.");
    if (!options.skipSeed && !options.browserOnly) {
      if (rehearsal) {
        if (process.env.MOMENTUM_BENCHMARK_REHEARSAL !== "1")
          throw new Error(
            "Rehearsal DB mode requires MOMENTUM_BENCHMARK_REHEARSAL=1.",
          );
        adminUrl = assertSafeBenchmarkDatabase(process.env.TEST_DATABASE_URL, {
          rehearsal: true,
        });
        databaseUrl = adminUrl.href;
      } else {
        adminUrl = assertSafeBenchmarkDatabase(process.env.TEST_DATABASE_URL);
        const database = await createDatabase(adminUrl);
        databaseName = database.name;
        databaseUrl = database.url;
      }
      if (!rehearsal) await migrate(databaseUrl);
      sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
      if (!options.baseUrl) {
        const port = new URL(base).port;
        child = spawn(
          process.execPath,
          [
            "node_modules/next/dist/bin/next",
            "start",
            "--hostname",
            "127.0.0.1",
            "--port",
            port,
          ],
          {
            cwd: ROOT,
            env: { ...process.env, DATABASE_URL: databaseUrl },
            stdio: "ignore",
            windowsHide: true,
          },
        );
        await waitForHealth(base, child);
      }
    }
    if (rehearsal && !/^[0-9a-f]{40}$/i.test(options.commit))
      throw new Error(
        "Rehearsal DB mode requires --commit with a 40-character source SHA.",
      );
    const commit =
      options.commit ||
      (
        await execute("git", ["rev-parse", "HEAD"], { cwd: ROOT })
      ).stdout.trim();
    const datasets = [];
    for (const size of options.sizes) {
      if (options.browserOnly) {
        const api = await measureApi(base, size, null, "", {
          skipBrowser: options.skipBrowser,
          browserOnly: true,
        });
        datasets.push({ size, endpoints: api.endpoints, worker: api.worker });
      } else if (sql) {
        const agentId = await seed(sql, size);
        const api = await measureApi(base, size, sql, agentId, {
          skipBrowser: options.skipBrowser,
          browserOnly: options.browserOnly,
        });
        datasets.push({
          size,
          endpoints: api.endpoints,
          database: await measureDatabase(sql),
          worker: rehearsal
            ? await observeRehearsalWorker(sql)
            : await measureWorker(databaseUrl, sql),
        });
      } else {
        const api = await measureApi(base, size, null, "", {
          skipBrowser: options.skipBrowser,
          browserOnly: options.browserOnly,
        });
        datasets.push({ size, endpoints: api.endpoints, worker: api.worker });
      }
    }
    const output = {
      benchmark: "momentum-m6-01",
      generatedAt: new Date().toISOString(),
      commit,
      node: process.version,
      base: isLoopback(new URL(base).hostname)
        ? "loopback"
        : "private-rehearsal",
      datasets,
      fixture: {
        prefix: PREFIX,
        epoch: FIXTURE_EPOCH,
        order: "offset ascending",
        shapeVersion: 2,
      },
      privacy: {
        rawInputsStored: false,
        credentialsStored: false,
        identifiersStored: false,
      },
      budgets: {
        healthReadyP95Ms: 150,
        captureP95Ms: 250,
        captureP99Ms: 500,
        searchP95At10kMs: 300,
        searchP95At50kMs: 600,
        assignmentP95Ms: 500,
        workerQueueWaitP95Ms: 2000,
      },
    };
    const outputPath = resolve(ROOT, options.output);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, JSON.stringify(output, null, 2) + "\n", "utf8");
    console.log(
      JSON.stringify(
        {
          output: options.output,
          datasets: datasets.map(({ size, worker }) => ({ size, worker })),
        },
        null,
        2,
      ),
    );
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await once(child, "exit").catch(() => undefined);
    }
    if (rehearsal && sql) await cleanRehearsal(sql).catch(() => undefined);
    if (sql) await sql.end({ timeout: 5 }).catch(() => undefined);
    if (adminUrl && databaseName)
      await dropDatabase(adminUrl, databaseName).catch(() => undefined);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
