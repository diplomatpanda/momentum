import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import postgres from "postgres";

const execute = promisify(execFile);
const migrationScript = fileURLToPath(
  new URL("./migrate.mjs", import.meta.url),
);
const restoreCapabilities = new WeakMap();

function assertFixtureAdminUrl() {
  if (!process.env.TEST_DATABASE_URL)
    throw new Error(
      "TEST_DATABASE_URL is required for the disposable destination fixture",
    );
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function makeDatabaseName(prefix) {
  if (!/^[a-z_][a-z0-9_]{0,29}$/i.test(prefix))
    throw new Error(`Invalid disposable database prefix: ${prefix}`);
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

async function attestRestoreConnection(client, name, baseline) {
  const nonce = randomUUID();
  await client.unsafe(
    "CREATE TEMP TABLE momentum_restore_attestation (nonce TEXT PRIMARY KEY) ON COMMIT PRESERVE ROWS",
  );
  await client`INSERT INTO momentum_restore_attestation (nonce) VALUES (${nonce})`;
  const capability = Object.freeze({});
  restoreCapabilities.set(
    capability,
    Object.freeze({ name, nonce, baseline, begin: client.begin.bind(client) }),
  );
  return capability;
}

export function requireRestoreSandboxCapability(value) {
  const state = restoreCapabilities.get(value);
  if (!state)
    throw new Error("restore requires a factory-issued disposable sandbox");
  return state;
}

export function revokeRestoreSandboxCapability(value) {
  restoreCapabilities.delete(value);
}

async function endClient(client, errors) {
  if (!client || typeof client.end !== "function") return;
  try {
    await client.end({ timeout: 5 });
  } catch (error) {
    errors.push(error);
  }
}

function freezeBaseline(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value.inventory);
  for (const rows of value.seeded?.values?.() ?? []) {
    for (const row of rows) Object.freeze(row);
    Object.freeze(rows);
  }
  return Object.freeze(value);
}

/** Create a migrated destination from TEST_DATABASE_URL only. */
export async function createDisposableDatabase(
  prefix = "momentum_m20_fixture",
  { migrate = true, sqlOptions = {}, assetRoot } = {},
) {
  assertFixtureAdminUrl();
  const adminUrl = new URL(process.env.TEST_DATABASE_URL);
  const name = makeDatabaseName(prefix);
  const database = new URL(adminUrl);
  database.pathname = `/${name}`;
  const databaseUrl = database.href;
  const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
  const restoreConnections = new Map();
  let sql;
  let restoreSandbox;
  let created = false;
  let generatedAssetRoot = assetRoot;
  let baseline;

  async function openRestoreSandbox() {
    const client = postgres(databaseUrl, { max: 1, prepare: false });
    try {
      const capability = await attestRestoreConnection(client, name, baseline);
      restoreConnections.set(capability, client);
      return capability;
    } catch (error) {
      await client.end({ timeout: 5 });
      throw error;
    }
  }

  try {
    await admin.unsafe(`CREATE DATABASE ${quoteIdentifier(name)}`);
    created = true;
    sql = postgres(databaseUrl, { max: 2, prepare: false, ...sqlOptions });
    if (migrate) {
      await execute(process.execPath, [migrationScript], {
        env: { ...process.env, DATABASE_URL: databaseUrl },
        windowsHide: true,
      });
    }
    try {
      const { captureRecoveryBaseline } =
        await import("./m20-selection-restore.mjs");
      baseline = freezeBaseline(
        await sql.begin((tx) => captureRecoveryBaseline(tx)),
      );
    } catch (error) {
      if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    }
    if (name.startsWith("momentum_m20_"))
      restoreSandbox = await openRestoreSandbox();
    if (!generatedAssetRoot)
      generatedAssetRoot = await mkdtemp(
        join(tmpdir(), "momentum-m20-assets-"),
      );
  } catch (error) {
    const cleanupErrors = [];
    await endClient(sql, cleanupErrors);
    if (created) {
      try {
        await admin.unsafe(
          `DROP DATABASE ${quoteIdentifier(name)} WITH (FORCE)`,
        );
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    await endClient(admin, cleanupErrors);
    if (cleanupErrors.length) error.cleanupErrors = cleanupErrors;
    throw error;
  }

  const handle = {
    admin,
    sql,
    database,
    url: databaseUrl,
    name,
    restoreSandbox,
    assetRoot: generatedAssetRoot,
    closed: false,
    async openRestoreSandbox() {
      if (handle.closed) throw new Error("Disposable database is closed.");
      if (!restoreSandbox)
        throw new Error(
          "This disposable database was not opened for restores.",
        );
      return openRestoreSandbox();
    },
    async close({ resources = [] } = {}) {
      if (handle.closed) return;
      handle.closed = true;
      const errors = [];
      const clients = new Set();
      for (const resource of resources) {
        const client = resource?.sql ?? resource;
        if (client) clients.add(client);
      }
      if (sql) clients.add(sql);
      for (const [capability, client] of restoreConnections) {
        revokeRestoreSandboxCapability(capability);
        clients.add(client);
      }
      restoreConnections.clear();
      for (const client of clients) await endClient(client, errors);
      try {
        await admin.unsafe(
          `DROP DATABASE ${quoteIdentifier(name)} WITH (FORCE)`,
        );
      } catch (error) {
        errors.push(error);
      }
      await endClient(admin, errors);
      if (errors.length)
        throw new AggregateError(errors, "Disposable database cleanup failed");
    },
  };
  return handle;
}

export async function createDisposableDestination(prefix, options = {}) {
  if (process.env.MOMENTUM_M20_FIXTURE_SERVICE !== "1")
    throw new Error(
      "disposable destination requires the dedicated fixture service sentinel",
    );
  if (!/^momentum_m20_[a-z0-9_]+$/i.test(prefix))
    throw new Error("disposable destination prefix must use momentum_m20_");
  assertFixtureAdminUrl();
  const url = new URL(process.env.TEST_DATABASE_URL);
  if (url.pathname !== "/fixture" || url.username !== "fixture")
    throw new Error("restore requires a dedicated fixture database and role");
  const admin = postgres(url.href, { max: 1, connect_timeout: 5 });
  try {
    const [check] = await admin`
      SELECT current_database() = 'fixture' AND current_user = 'fixture'
        AND NOT EXISTS (
          SELECT 1 FROM pg_tables WHERE schemaname='public'
        ) AS dedicated
    `;
    if (!check?.dedicated)
      throw new Error("restore fixture administration database is not empty");
  } finally {
    await admin.end({ timeout: 5 });
  }
  return createDisposableDatabase(prefix, options);
}

export async function withDisposableDatabase(prefix, action, options = {}) {
  const database = await createDisposableDatabase(prefix, options);
  try {
    return await action(database);
  } finally {
    await database.close({ resources: options.resources ?? [] });
  }
}
