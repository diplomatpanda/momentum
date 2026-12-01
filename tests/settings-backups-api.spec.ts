import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { GET, POST } from "../app/api/settings/backups/route";

test.describe.configure({ mode: "serial" });

const originalPassphraseHash =
  process.env.MOMENTUM_BACKUP_OPERATOR_PASSPHRASE_SHA256;
const originalNodeEnv = process.env.NODE_ENV;
const originalHttpsOrigin = process.env.MOMENTUM_HTTPS_ORIGIN;
const originalProxyToken = process.env.MOMENTUM_BACKUP_PROXY_TOKEN;
const environment = process.env as Record<string, string | undefined>;
let spoolRoot = "";

const snapshot = {
  backups: [
    {
      id: "backup-2026-11-30",
      name: "momentum-2026-11-30.dump",
      createdAt: "2026-11-30T03:30:00.000Z",
      sizeBytes: 4096,
      contentSummary: "PostgreSQL and managed attachments",
      sha256: "a".repeat(64),
    },
  ],
  progress: {
    state: "idle",
    message: "No backup job is running.",
    jobId: null,
    startedAt: null,
    finishedAt: null,
  },
  capabilities: { canCreate: true, canRestore: true },
};

function request(init: RequestInit = {}) {
  return new Request("https://momentum.example/api/settings/backups", {
    ...init,
    headers: {
      host: "momentum.example",
      origin: "https://momentum.example",
      "sec-fetch-site": "same-origin",
      ...(init.headers ?? {}),
    },
  });
}

test.beforeEach(() => {
  process.env.MOMENTUM_BACKUP_SPOOL_ROOT = spoolRoot;
  delete process.env.MOMENTUM_BACKUP_OPERATOR_PASSPHRASE_SHA256;
});

test.beforeAll(async () => {
  spoolRoot = await mkdtemp(join(tmpdir(), "momentum-backup-test-"));
  await mkdir(join(spoolRoot, "state"), { recursive: true });
  await mkdir(join(spoolRoot, "receipts"), { recursive: true });
  await writeFile(
    join(spoolRoot, "receipts", "index.json"),
    JSON.stringify({ schemaVersion: 1, backups: snapshot.backups }),
  );
  await writeFile(
    join(spoolRoot, "state", "restore-state.json"),
    JSON.stringify({
      schemaVersion: 1,
      status: "ready",
      backupId: null,
      updatedAt: "2026-11-30T03:30:00.000Z",
    }),
  );
});

test.afterAll(() => {
  delete process.env.MOMENTUM_BACKUP_SPOOL_ROOT;
  if (originalNodeEnv === undefined) delete environment.NODE_ENV;
  else environment.NODE_ENV = originalNodeEnv;
  if (originalHttpsOrigin === undefined)
    delete process.env.MOMENTUM_HTTPS_ORIGIN;
  else process.env.MOMENTUM_HTTPS_ORIGIN = originalHttpsOrigin;
  if (originalProxyToken === undefined)
    delete process.env.MOMENTUM_BACKUP_PROXY_TOKEN;
  else process.env.MOMENTUM_BACKUP_PROXY_TOKEN = originalProxyToken;
  void rm(spoolRoot, { recursive: true, force: true });
  if (originalPassphraseHash === undefined)
    delete process.env.MOMENTUM_BACKUP_OPERATOR_PASSPHRASE_SHA256;
  else
    process.env.MOMENTUM_BACKUP_OPERATOR_PASSPHRASE_SHA256 =
      originalPassphraseHash;
});

test("reads only reduced backup metadata and progress from the host spool", async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    backups: snapshot.backups,
    progress: snapshot.progress,
    capabilities: { canCreate: true, canRestore: false },
  });
});

test("requires explicit create confirmation and queues a typed create job", async () => {
  let body = "";
  expect(
    (
      await POST(
        request({ method: "POST", body: JSON.stringify({ action: "create" }) }),
      )
    ).status,
  ).toBe(400);
  const response = await POST(
    request({
      method: "POST",
      body: JSON.stringify({ action: "create", confirmCreate: true }),
    }),
  );
  expect(response.status).toBe(202);
  const files = await readdir(join(spoolRoot, "incoming"));
  expect(files).toHaveLength(1);
  body = await readFile(join(spoolRoot, "incoming", files[0]), "utf8");
  expect(JSON.parse(body)).toMatchObject({
    schemaVersion: 1,
    kind: "create",
    requestedBy: "local",
  });
});

test("requires the passphrase and exact selected backup before restore", async () => {
  const passphrase = "operator test phrase";
  process.env.MOMENTUM_BACKUP_OPERATOR_PASSPHRASE_SHA256 = createHash("sha256")
    .update(passphrase)
    .digest("hex");
  const mismatch = await POST(
    request({
      method: "POST",
      body: JSON.stringify({
        action: "restore",
        backupId: "backup-2026-11-30",
        confirmBackupId: "different-backup",
        operatorPassphrase: passphrase,
      }),
    }),
  );
  expect(mismatch.status).toBe(400);
  const response = await POST(
    request({
      method: "POST",
      body: JSON.stringify({
        action: "restore",
        backupId: "backup-2026-11-30",
        confirmBackupId: "backup-2026-11-30",
        operatorPassphrase: passphrase,
      }),
    }),
  );
  expect(response.status).toBe(202);
  const files = await readdir(join(spoolRoot, "incoming"));
  const restoreEnvelope = await Promise.all(
    files.map(async (file) =>
      JSON.parse(await readFile(join(spoolRoot, "incoming", file), "utf8")),
    ),
  ).then((entries) => entries.find((entry) => entry.kind === "restore"));
  expect(restoreEnvelope).toMatchObject({
    schemaVersion: 1,
    kind: "restore",
    backupId: "backup-2026-11-30",
    confirmed: true,
    requestedBy: "local",
  });
  expect(JSON.stringify(restoreEnvelope)).not.toContain(passphrase);
});

test("rejects cross-origin settings requests before contacting the bridge", async () => {
  const response = await GET(
    new Request("https://momentum.example/api/settings/backups", {
      headers: {
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      },
    }),
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: "This private settings action is not allowed.",
  });
});

test("requires Caddy transport proof and private HTTPS Origin in production", async () => {
  const previous = environment.NODE_ENV;
  environment.NODE_ENV = "production";
  process.env.MOMENTUM_HTTPS_ORIGIN = "https://momentum.example";
  process.env.MOMENTUM_BACKUP_PROXY_TOKEN = "private-proxy-token";
  try {
    const allowedRead = await GET(
      new Request("http://untrusted-lan-host/api/settings/backups", {
        headers: {
          host: "momentum.example",
          "x-momentum-backup-transport": "private-proxy-token",
        },
      }),
    );
    expect(allowedRead.status).toBe(200);
    const missingOriginOnWrite = await POST(
      new Request("http://untrusted-lan-host/api/settings/backups", {
        method: "POST",
        headers: {
          host: "momentum.example",
          "x-momentum-backup-transport": "private-proxy-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "create", confirmCreate: true }),
      }),
    );
    expect(missingOriginOnWrite.status).toBe(403);
  } finally {
    if (previous === undefined) delete environment.NODE_ENV;
    else environment.NODE_ENV = previous;
  }
});

test("Settings backups UI confirms create and selected restore, then shows a safe error", async ({
  page,
}) => {
  let restoreAttempts = 0;
  const jobs: unknown[] = [];
  await page.route("**/api/settings/backups", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: snapshot });
      return;
    }
    const body = route.request().postDataJSON();
    jobs.push(body);
    if (body.action === "restore" && restoreAttempts++ === 0) {
      await route.fulfill({
        status: 403,
        json: { error: "The operator passphrase was not accepted." },
      });
      return;
    }
    await route.fulfill({
      status: 202,
      json: {
        accepted: true,
        jobId: "job-ui-1",
        type: body.action === "create" ? "create_backup" : "restore_backup",
        backupId: body.backupId ?? null,
        progress: snapshot.progress,
      },
    });
  });

  await page.goto("/settings");
  await page.getByRole("button", { name: /Backups/ }).click();
  await page
    .getByRole("button", { name: "Create backup", exact: true })
    .click();
  const createDialog = page.getByRole("dialog", { name: "Create backup" });
  await createDialog.getByRole("checkbox").check();
  await createDialog
    .getByRole("button", { name: "Create backup", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "backup was queued" }),
  ).toBeVisible();

  await page.getByRole("radio", { name: /momentum-2026-11-30/ }).check();
  await page.getByRole("button", { name: "Load backup", exact: true }).click();
  const restoreDialog = page.getByRole("dialog", { name: "Load backup" });
  await restoreDialog.getByRole("checkbox").check();
  await restoreDialog.getByLabel("Operator passphrase").fill("wrong phrase");
  await restoreDialog
    .getByRole("button", { name: "Load backup", exact: true })
    .click();
  await expect(page.locator("p[role=alert]")).toContainText(
    "passphrase was not accepted",
  );
  await restoreDialog.getByLabel("Operator passphrase").fill("operator phrase");
  await restoreDialog
    .getByRole("button", { name: "Load backup", exact: true })
    .click();
  await expect(restoreDialog).toHaveCount(0);
  expect(jobs).toEqual([
    { action: "create", confirmCreate: true },
    expect.objectContaining({
      action: "restore",
      backupId: "backup-2026-11-30",
      confirmBackupId: "backup-2026-11-30",
    }),
    expect.objectContaining({
      action: "restore",
      backupId: "backup-2026-11-30",
      confirmBackupId: "backup-2026-11-30",
    }),
  ]);
});
