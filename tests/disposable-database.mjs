import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";

const execute = promisify(execFile);
const restoreCapabilities = new WeakMap();
const migrationScript = fileURLToPath(
  new URL("../scripts/migrate.mjs", import.meta.url),
);

function assertTestDatabaseUrl() {
  if (!process.env.TEST_DATABASE_URL) {
    throw new Error(
      "Set TEST_DATABASE_URL to a disposable PostgreSQL instance with database creation privileges.",
    );
  }
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function makeDatabaseName(prefix) {
  if (!/^[a-z_][a-z0-9_]{0,29}$/i.test(prefix)) {
    throw new Error(`Invalid disposable database prefix: ${prefix}`);
  }
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

async function attestRestoreConnection(client, name) {
  const nonce = randomUUID();
  await client.unsafe(
    "CREATE TEMP TABLE momentum_restore_attestation (nonce TEXT PRIMARY KEY) ON COMMIT PRESERVE ROWS",
  );
  await client`INSERT INTO momentum_restore_attestation (nonce) VALUES (${nonce})`;
  const capability = Object.freeze({});
  restoreCapabilities.set(
    capability,
    Object.freeze({ name, nonce, begin: client.begin.bind(client) }),
  );
  return capability;
}

export function requireRestoreSandboxCapability(value) {
  const state = restoreCapabilities.get(value);
  if (!state)
    throw new Error("restore requires a factory-issued disposable sandbox");
  return state;
}

async function endClient(client, errors) {
  if (!client || typeof client.end !== "function") return;
  try {
    await client.end({ timeout: 5 });
  } catch (error) {
    errors.push(error);
  }
}

/**
 * Create an isolated PostgreSQL database for a test.
 *
 * The returned database is migrated by default. Set migrate:false when a test
 * needs to observe an empty or pre-migration database. Call `close({resources})`
 * in a finally block; resources may be postgres clients or worker-like objects
 * exposing a `.sql` client. `withDisposableDatabase` is safer for most tests.
 */
export async function createDisposableDatabase(
  prefix,
  { migrate = true, sqlOptions = {} } = {},
) {
  assertTestDatabaseUrl();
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

  async function openRestoreSandbox() {
    const client = postgres(databaseUrl, { max: 1, prepare: false });
    try {
      const capability = await attestRestoreConnection(client, name);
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
    sql = postgres(database.href, {
      max: 2,
      prepare: false,
      ...sqlOptions,
    });
    if (migrate) {
      await execute(process.execPath, [migrationScript], {
        env: { ...process.env, DATABASE_URL: database.href },
        windowsHide: true,
      });
    }
    if (name.startsWith("momentum_m20_"))
      restoreSandbox = await openRestoreSandbox();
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
    url: database.href,
    name,
    restoreSandbox,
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
        restoreCapabilities.delete(capability);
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

/** Run a test action against an isolated, migrated database and always clean it up. */
export async function withDisposableDatabase(prefix, action, options = {}) {
  const database = await createDisposableDatabase(prefix, options);
  try {
    return await action(database);
  } finally {
    await database.close({ resources: options.resources ?? [] });
  }
}
