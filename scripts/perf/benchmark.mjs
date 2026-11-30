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
import { createHash, randomUUID } from "node:crypto";
import postgres from "postgres";
import { readM9Environment, readM9FixtureFingerprint } from "./protocol.mjs";

const execute = promisify(execFile);
const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const PREFIX = "M6BENCH";
const FIXTURE_EPOCH = "2026-01-01T00:00:00.000Z";
const M9_PROTOCOL = process.env.MOMENTUM_PERF_PROTOCOL === "9";
const M9_IDLE_PICKUP_SAMPLES = 12;
const M9_CAPTURE_SAMPLES = 100;
const BENCHMARK_HARNESSES = [
  {
    id: "mock",
    name: "Local simulation",
    simulated: true,
    available: true,
    capabilities: ["read_library", "write_draft"],
    features: {
      continuation: false,
      toolApprovals: false,
      simulatedApproval: true,
    },
  },
];

class BenchmarkRequestError extends Error {
  constructor(code, status = null) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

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

export function assertSafeBenchmarkDatabase(
  raw,
  { rehearsal = false, m9 = false } = {},
) {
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
  const rehearsalDatabase =
    database === "momentum_perf" ||
    (m9 && database === "momentum_m9_rehearsal");
  if (
    ["momentum", "production", "prod", "main"].includes(database) ||
    (knownRehearsalHost && !rehearsalDatabase) ||
    (rehearsal && m9 && !rehearsalDatabase)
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

function fixtureUuid(kind, offset) {
  const hex = createHash("sha256")
    .update(`${PREFIX}:${kind}:${offset}`)
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
    seedOnly: false,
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
    else if (arg === "--seed-only") result.seedOnly = true;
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

// The application intentionally treats a stale heartbeat as unavailable. The
// disposable benchmark can spend longer than that TTL in its page/search/
// capture phase, so refresh the synthetic fixture immediately before the
// assignment workload. Rehearsal mode does not call this helper.
async function refreshBenchmarkHeartbeat(sql) {
  await sql`INSERT INTO worker_heartbeat(id,status,harnesses,checked_at)
    VALUES (1,'idle',${JSON.stringify(BENCHMARK_HARNESSES)}::text::jsonb,now())
    ON CONFLICT (id) DO UPDATE SET status='idle',harnesses=EXCLUDED.harnesses,checked_at=now()`;
}

async function seed(sql, size) {
  await sql`DELETE FROM content_items WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM quests WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM projects WHERE name LIKE ${PREFIX + "%"}`;
  if (M9_PROTOCOL)
    await sql`VACUUM (FULL, ANALYZE) content_items, projects, quests,
      project_events, agent_runs, run_artifacts, run_events`;
  const now = FIXTURE_EPOCH;
  for (let start = 0; start < size; start += 1000) {
    const rows = [];
    for (
      let offset = start;
      offset < Math.min(start + 1000, size);
      offset += 1
    ) {
      const id = M9_PROTOCOL ? fixtureUuid("content", offset) : uuid();
      const requestId = M9_PROTOCOL ? fixtureUuid("capture", offset) : uuid();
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
  await refreshBenchmarkHeartbeat(sql);
  await sql`VACUUM (ANALYZE) content_items`;
  if (M9_PROTOCOL) {
    const [{ count }] = await sql`SELECT count(*)::int FROM content_items`;
    if (count !== size)
      throw new Error(
        "Rehearsal content table does not match the fixture size.",
      );
  }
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

function parseServerTiming(response) {
  const header = response.headers?.get?.("server-timing");
  if (!header) return null;
  for (const entry of header.split(",")) {
    const match = entry.trim().match(/^[^;]+;dur=([0-9]+(?:\.[0-9]+)?)/i);
    if (match) return Number(match[1]);
  }
  return null;
}

function responseError(response, code = "http_error") {
  return new BenchmarkRequestError(code, response.status);
}

async function measure(label, fn, count = 1) {
  if (
    M9_PROTOCOL &&
    (label === "health" ||
      label === "ready" ||
      label.startsWith("page-") ||
      label.startsWith("search-") ||
      label.startsWith("db-"))
  ) {
    for (let i = 0; i < 3; i += 1) await fn(i);
  }
  const samples = [];
  const serverTimingSamples = [];
  const errorKinds = {};
  let errors = 0;
  for (let i = 0; i < count; i += 1) {
    const started = performance.now();
    try {
      const result = await fn(i);
      samples.push(performance.now() - started);
      if (result?.serverTimingMs != null)
        serverTimingSamples.push(result.serverTimingMs);
    } catch (error) {
      errors += 1;
      if (M9_PROTOCOL) {
        const code =
          error instanceof BenchmarkRequestError
            ? error.code
            : "benchmark_error";
        errorKinds[code] = (errorKinds[code] ?? 0) + 1;
      }
    }
  }
  const result = { label, ...summarize(samples, errors) };
  if (M9_PROTOCOL) {
    result.errorKinds = errorKinds;
    if (serverTimingSamples.length)
      result.serverTiming = summarize(serverTimingSamples);
  }
  return result;
}

export async function request(base, path, init, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.arrayBuffer();
  if (!response.ok) throw responseError(response);
  if (
    options.expectedStatuses &&
    !options.expectedStatuses.includes(response.status)
  )
    throw responseError(response, "unexpected_status");
  let payload;
  if (options.validate || options.parseJson) {
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      throw new BenchmarkRequestError("invalid_json", response.status);
    }
    if (options.validate) {
      try {
        options.validate(payload);
      } catch (error) {
        if (error instanceof BenchmarkRequestError) throw error;
        throw new BenchmarkRequestError("unexpected_shape", response.status);
      }
    }
  }
  return {
    status: response.status,
    serverTimingMs: parseServerTiming(response),
    ...(options.parseJson ? { payload } : {}),
  };
}

function assignmentInput(questId, agentId, requestId, goal) {
  return {
    requestId,
    questVersion: 1,
    agentId,
    agentVersion: 1,
    harnessId: "mock",
    goal,
    includeQuestNotes: true,
    items: [],
    capabilityIds: ["write_draft"],
    scenario: "draft",
  };
}

async function prepareAssignment(
  base,
  sql,
  fixture,
  agentId,
  goal,
  refreshHeartbeat = false,
) {
  const requestId = uuid();
  const input = assignmentInput(fixture.questId, agentId, requestId, goal);
  if (refreshHeartbeat) await refreshBenchmarkHeartbeat(sql);
  const response = await request(
    base,
    `/api/quests/${fixture.questId}/runs/preflight`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify(input),
    },
    { expectedStatuses: [200], parseJson: true },
  );
  const fingerprint = response.payload?.preflight?.fingerprint;
  if (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(fingerprint))
    throw new BenchmarkRequestError("unexpected_shape", response.status);
  if (refreshHeartbeat) await refreshBenchmarkHeartbeat(sql);
  return { ...input, preflightFingerprint: fingerprint };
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

export function validateSearchPayload(payload) {
  if (!payload || typeof payload !== "object")
    throw new BenchmarkRequestError("unexpected_shape");
  if (payload.libraryUnavailable !== false)
    throw new BenchmarkRequestError("library_unavailable");
  if (payload.workspaceUnavailable !== false)
    throw new BenchmarkRequestError("workspace_unavailable");
  for (const key of ["library", "projects", "quests"]) {
    if (!Array.isArray(payload[key]))
      throw new BenchmarkRequestError("unexpected_shape");
  }
}

async function measureApi(
  base,
  size,
  sql,
  agentId,
  {
    skipBrowser = false,
    browserOnly = false,
    refreshHeartbeatBeforeAssignments = false,
  } = {},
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
  const searchQueries = M9_PROTOCOL
    ? [
        ["search-title", `${PREFIX} 7`],
        ["search-url", "https://example.invalid/benchmark/4"],
        ["search-body", "searchable research"],
        ["search-composite", PREFIX],
        ["search-empty", ""],
      ]
    : [
        ["search-term", `${PREFIX} 7`],
        ["search-term", "https://example.invalid/benchmark/4"],
        ["search-term", "searchable research"],
        ["search-term", PREFIX],
        ["search-empty", ""],
      ];
  for (const [label, query] of searchQueries) {
    endpoints.push(
      await measure(
        label,
        () =>
          request(
            base,
            `/api/search?q=${encodeURIComponent(query)}&includeArchived=true`,
            undefined,
            M9_PROTOCOL ? { validate: validateSearchPayload } : undefined,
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
  const captureFreshSamples = [];
  const captureReplaySamples = [];
  const captureFreshServerTiming = [];
  const captureReplayServerTiming = [];
  let captureFreshErrors = 0;
  let captureReplayErrors = 0;
  const captureFreshErrorKinds = {};
  const captureReplayErrorKinds = {};
  const capture = await measure(
    "capture",
    async (index) => {
      const requestId = uuid();
      const freshStarted = performance.now();
      try {
        const fresh = await request(
          base,
          "/api/library",
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: base },
            body: JSON.stringify({
              requestId,
              text: `${PREFIX} capture ${size}-${index}`,
              context: "M6 benchmark",
            }),
          },
          M9_PROTOCOL ? { expectedStatuses: [201] } : undefined,
        );
        if (M9_PROTOCOL) {
          captureFreshSamples.push(performance.now() - freshStarted);
          if (fresh.serverTimingMs != null)
            captureFreshServerTiming.push(fresh.serverTimingMs);
        }
      } catch (error) {
        if (M9_PROTOCOL) {
          captureFreshErrors += 1;
          const code =
            error instanceof BenchmarkRequestError
              ? error.code
              : "benchmark_error";
          captureFreshErrorKinds[code] =
            (captureFreshErrorKinds[code] ?? 0) + 1;
        }
        throw error;
      }
      if (index % 10 === 0) {
        const replayStarted = performance.now();
        try {
          const replay = await request(
            base,
            "/api/library",
            {
              method: "POST",
              headers: { "Content-Type": "application/json", Origin: base },
              body: JSON.stringify({
                requestId,
                text: `${PREFIX} capture ${size}-${index}`,
                context: "M6 benchmark",
              }),
            },
            M9_PROTOCOL ? { expectedStatuses: [200] } : undefined,
          );
          if (M9_PROTOCOL) {
            captureReplaySamples.push(performance.now() - replayStarted);
            if (replay.serverTimingMs != null)
              captureReplayServerTiming.push(replay.serverTimingMs);
          }
        } catch (error) {
          if (M9_PROTOCOL) {
            captureReplayErrors += 1;
            const code =
              error instanceof BenchmarkRequestError
                ? error.code
                : "benchmark_error";
            captureReplayErrorKinds[code] =
              (captureReplayErrorKinds[code] ?? 0) + 1;
          }
          throw error;
        }
      }
    },
    M9_PROTOCOL ? M9_CAPTURE_SAMPLES : 100,
  );
  if (M9_PROTOCOL) {
    capture.freshTiming = {
      ...summarize(captureFreshSamples, captureFreshErrors),
      errorKinds: captureFreshErrorKinds,
      ...(captureFreshServerTiming.length
        ? { serverTiming: summarize(captureFreshServerTiming) }
        : {}),
    };
    capture.replayTiming = {
      ...summarize(captureReplaySamples, captureReplayErrors),
      errorKinds: captureReplayErrorKinds,
      ...(captureReplayServerTiming.length
        ? { serverTiming: summarize(captureReplayServerTiming) }
        : {}),
    };
  }
  endpoints.push(capture);
  if (!sql)
    return {
      endpoints,
      worker: { skipped: true, reason: "--skip-seed rehearsal mode" },
    };
  // Exercise the full waiting capacity without mixing expected 429s into timing.
  if (refreshHeartbeatBeforeAssignments) await refreshBenchmarkHeartbeat(sql);
  const fixtures = await createAssignmentFixtures(sql, 8, agentId);
  for (const fixture of fixtures) {
    fixture.assignment = await prepareAssignment(
      base,
      sql,
      fixture,
      agentId,
      `${PREFIX}: produce a short synthetic research draft.`,
      refreshHeartbeatBeforeAssignments,
    );
  }
  endpoints.push(
    await measure(
      "assignment",
      async (index) => {
        const fixture = fixtures[index];
        await request(
          base,
          `/api/quests/${fixture.questId}/runs`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: base },
            body: JSON.stringify(fixture.assignment),
          },
          M9_PROTOCOL ? { expectedStatuses: [201] } : undefined,
        );
        if (!M9_PROTOCOL && index % 10 === 0)
          await request(base, `/api/quests/${fixture.questId}/runs`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: base },
            body: JSON.stringify(fixture.assignment),
          });
      },
      fixtures.length,
    ),
  );
  return { endpoints, workerFixtures: fixtures.length };
}

async function idlePickupSample(worker, sql, base, agentId, index) {
  const [fixture] = await createAssignmentFixtures(sql, 1, agentId);
  const assignment = await prepareAssignment(
    base,
    sql,
    fixture,
    agentId,
    `${PREFIX}: idle pickup ${index}`,
    true,
  );
  await request(
    base,
    `/api/quests/${fixture.questId}/runs`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify(assignment),
    },
    { expectedStatuses: [201] },
  );
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const [{ pending }] =
      await sql`SELECT count(*)::int AS pending FROM agent_runs WHERE quest_id=${fixture.questId} AND status IN ('queued','running')`;
    if (!pending) break;
    const result = await worker.runOnce();
    if (!result.processed)
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
  const [row] =
    await sql`SELECT status, EXTRACT(EPOCH FROM (started_at-created_at)) * 1000 AS wait_ms FROM agent_runs WHERE request_id=${assignment.requestId}`;
  if (!row || row.status !== "completed" || row.wait_ms == null)
    throw new BenchmarkRequestError("worker_incomplete");
  return Number(row.wait_ms);
}

async function measureWorker(databaseUrl, sql, base = "", agentId = "") {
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
      const pressureOutcomes = await workerOutcomes(sql);
      let idleSummary = null;
      if (M9_PROTOCOL && base && agentId) {
        const idleSamples = [];
        let idleErrors = 0;
        for (let index = 0; index < M9_IDLE_PICKUP_SAMPLES; index += 1) {
          try {
            idleSamples.push(
              await idlePickupSample(worker, sql, base, agentId, index),
            );
            processed += 1;
          } catch {
            idleErrors += 1;
          }
        }
        idleSummary = summarize(idleSamples, idleErrors);
      }
      const result = {
        processed,
        ...summarize(samples),
        ...(await workerOutcomes(sql)),
        batchCompleted: pressureOutcomes.completed,
        idlePickupMs: pressureOutcomes.idlePickupMs,
        backloggedQueueWait: pressureOutcomes.backloggedQueueWait,
        ...(idleSummary
          ? {
              idlePickup: idleSummary,
              idlePickupSampleCount: M9_IDLE_PICKUP_SAMPLES,
            }
          : {}),
      };
      return result;
    } finally {
      await worker.sql.end({ timeout: 5 });
    }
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

async function externalIdlePickupSample(sql, base, agentId, index) {
  const [fixture] = await createAssignmentFixtures(sql, 1, agentId);
  const assignment = await prepareAssignment(
    base,
    sql,
    fixture,
    agentId,
    `${PREFIX}: external idle pickup ${index}`,
  );
  await request(
    base,
    `/api/quests/${fixture.questId}/runs`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify(assignment),
    },
    { expectedStatuses: [201] },
  );
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    const [row] =
      await sql`SELECT status, EXTRACT(EPOCH FROM (started_at-created_at)) * 1000 AS wait_ms FROM agent_runs WHERE request_id=${assignment.requestId}`;
    if (row?.status === "completed" && row.wait_ms != null)
      return Number(row.wait_ms);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  throw new BenchmarkRequestError("worker_incomplete");
}

async function observeRehearsalWorker(sql, base = "", agentId = "") {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (!(await pendingAssignments(sql))) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  const pressureOutcomes = await workerOutcomes(sql);
  const result = {
    externalWorker: true,
    ...pressureOutcomes,
    batchCompleted: pressureOutcomes.completed,
  };
  if (M9_PROTOCOL && base && agentId) {
    const samples = [];
    let errors = 0;
    for (let index = 0; index < M9_IDLE_PICKUP_SAMPLES; index += 1) {
      try {
        samples.push(await externalIdlePickupSample(sql, base, agentId, index));
      } catch {
        errors += 1;
      }
    }
    result.idlePickup = summarize(samples, errors);
    result.idlePickupSampleCount = M9_IDLE_PICKUP_SAMPLES;
    Object.assign(result, await workerOutcomes(sql));
    result.idlePickupMs = pressureOutcomes.idlePickupMs;
    result.backloggedQueueWait = pressureOutcomes.backloggedQueueWait;
  }
  return result;
}

async function cleanRehearsal(sql) {
  await sql`DELETE FROM content_items WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM quests WHERE title LIKE ${PREFIX + "%"}`;
  await sql`DELETE FROM projects WHERE name LIKE ${PREFIX + "%"}`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return printHelp();
  const m9Environment = M9_PROTOCOL ? readM9Environment() : null;
  const m9FixtureFingerprint = M9_PROTOCOL ? readM9FixtureFingerprint() : null;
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
    if (options.seedOnly && !M9_PROTOCOL)
      throw new Error("--seed-only requires MOMENTUM_PERF_PROTOCOL=9.");
    if (options.seedOnly && !rehearsal)
      throw new Error("--seed-only requires --use-rehearsal-db.");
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
          m9: M9_PROTOCOL,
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
    if (options.seedOnly) {
      const size = options.sizes[0];
      const agentId = await seed(sql, size);
      await createAssignmentFixtures(sql, 8, agentId);
      console.log(JSON.stringify({ seeded: true, size, readyQuests: 8 }));
      return;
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
          refreshHeartbeatBeforeAssignments: !rehearsal,
        });
        datasets.push({
          size,
          endpoints: api.endpoints,
          database: await measureDatabase(sql),
          worker: rehearsal
            ? await observeRehearsalWorker(sql, base, agentId)
            : await measureWorker(databaseUrl, sql, base, agentId),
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
      ...(M9_PROTOCOL
        ? {
            protocol: 9,
            workload: {
              kind: "api",
              datasetSizes: options.sizes,
              searchLabels: [
                "search-title",
                "search-url",
                "search-body",
                "search-composite",
                "search-empty",
              ],
              captureSamples: M9_CAPTURE_SAMPLES,
              captureReplaySamples: M9_CAPTURE_SAMPLES / 10,
              assignmentPressure: 8,
              idlePickupSamples: M9_IDLE_PICKUP_SAMPLES,
            },
            environment: m9Environment,
            fixtureFingerprint: m9FixtureFingerprint,
          }
        : {}),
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
        shapeVersion: M9_PROTOCOL ? 3 : 2,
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
    if (rehearsal && sql && !options.seedOnly)
      await cleanRehearsal(sql).catch(() => undefined);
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
