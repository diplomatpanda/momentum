import { createHash, timingSafeEqual, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  writeFile,
  readdir,
} from "node:fs/promises";
import path from "node:path";

/** Reduced metadata/status exposed by the host spool; backup payloads stay outside the container. */
export type BackupSummary = {
  id: string;
  name: string;
  createdAt: string;
  sizeBytes: number;
  contentSummary: string;
  sha256: string;
};

export type BackupProgress = {
  state: "idle" | "queued" | "running" | "succeeded" | "failed";
  message: string;
  jobId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type BackupCapabilities = { canCreate: boolean; canRestore: boolean };
export type BackupSnapshot = {
  backups: BackupSummary[];
  progress: BackupProgress;
  capabilities: BackupCapabilities;
};
export type BackupJobType = "create_backup" | "restore_backup";
export type BackupJobReceipt = {
  accepted: true;
  jobId: string;
  type: BackupJobType;
  backupId: string | null;
  progress: BackupProgress;
};

export class BackupBridgeError extends Error {
  readonly status: number;
  readonly code: "unavailable" | "misconfigured" | "invalid_response";

  constructor(
    message: string,
    options: { status?: number; code?: BackupBridgeError["code"] } = {},
  ) {
    super(message);
    this.name = "BackupBridgeError";
    this.status = options.status ?? 503;
    this.code = options.code ?? "unavailable";
  }
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const BACKUP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REQUEST_ID = /^[0-9a-f-]{36}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function configuredSpoolRoot() {
  const root = process.env.MOMENTUM_BACKUP_SPOOL_ROOT?.trim();
  if (!root || !path.isAbsolute(root))
    throw new BackupBridgeError("Backup service is not configured.", {
      code: "misconfigured",
    });
  return path.resolve(root);
}

function underRoot(root: string, child: string) {
  const relative = path.relative(root, child);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

async function safePath(relative: string, createParent = false) {
  const root = configuredSpoolRoot();
  const target = path.resolve(root, relative);
  if (!underRoot(root, target))
    throw new BackupBridgeError("Backup service is not configured.", {
      code: "misconfigured",
    });
  if (createParent) await mkdir(path.dirname(target), { recursive: true });
  return { root, target };
}

async function readSpoolJson(relative: string, optional = false) {
  const { root, target } = await safePath(relative);
  try {
    const resolvedRoot = await realpath(root);
    const resolvedTarget = await realpath(/* turbopackIgnore: true */ target);
    if (!underRoot(resolvedRoot, resolvedTarget))
      throw new Error("outside spool");
    const stat = await lstat(resolvedTarget);
    if (!stat.isFile()) throw new Error("status is not a file");
    const content = await readFile(resolvedTarget, "utf8");
    if (Buffer.byteLength(content, "utf8") > MAX_RESPONSE_BYTES)
      throw new Error("status too large");
    return JSON.parse(content) as unknown;
  } catch (error) {
    if (
      optional &&
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    )
      return null;
    if (error instanceof SyntaxError)
      throw new BackupBridgeError(
        "Backup service returned an invalid response.",
        { code: "invalid_response" },
      );
    if (error instanceof BackupBridgeError) throw error;
    throw new BackupBridgeError("Backup service is unavailable.");
  }
}

async function writeRequest(input: { type: BackupJobType; backupId?: string }) {
  const requestId = randomUUID();
  const { target } = await safePath(
    path.join("incoming", `${requestId}.json`),
    true,
  );
  const temp = `${target}.${randomUUID()}.tmp`;
  const body = JSON.stringify({
    schemaVersion: 1,
    jobId: requestId,
    requestedAt: new Date().toISOString(),
    requestedBy: "local",
    kind: input.type === "create_backup" ? "create" : "restore",
    ...(input.backupId ? { backupId: input.backupId, confirmed: true } : {}),
  });
  try {
    await writeFile(temp, body, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(temp, target);
  } catch {
    throw new BackupBridgeError("Backup service is unavailable.");
  }
  return requestId;
}

function validDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function asBackupSummary(value: unknown): BackupSummary | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string" ||
    !BACKUP_ID.test(row.id) ||
    typeof row.name !== "string" ||
    row.name.length < 1 ||
    row.name.length > 160 ||
    !validDate(row.createdAt) ||
    !Number.isSafeInteger(row.sizeBytes) ||
    (row.sizeBytes as number) < 0 ||
    typeof row.contentSummary !== "string" ||
    row.contentSummary.length > 500 ||
    typeof row.sha256 !== "string" ||
    !SHA256.test(row.sha256)
  )
    return null;
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    sizeBytes: row.sizeBytes as number,
    contentSummary: row.contentSummary,
    sha256: row.sha256,
  };
}

export async function getBackupSnapshot(): Promise<BackupSnapshot> {
  try {
    await realpath(/* turbopackIgnore: true */ configuredSpoolRoot());
  } catch {
    throw new BackupBridgeError("Backup service is unavailable.");
  }
  const index = await readSpoolJson(path.join("receipts", "index.json"), true);
  const state = await readSpoolJson(
    path.join("state", "restore-state.json"),
    true,
  );
  if (
    index !== null &&
    (typeof index !== "object" ||
      !Array.isArray((index as Record<string, unknown>).backups))
  )
    throw new BackupBridgeError(
      "Backup service returned an invalid response.",
      { code: "invalid_response" },
    );
  const indexRow =
    index && typeof index === "object"
      ? (index as Record<string, unknown>)
      : { backups: [] };
  if (
    state !== null &&
    (typeof state !== "object" ||
      !["ready", "backing_up", "restoring", "rolled_back", "failed"].includes(
        (state as Record<string, unknown>).status as string,
      ))
  )
    throw new BackupBridgeError(
      "Backup service returned an invalid response.",
      { code: "invalid_response" },
    );
  const row =
    state && typeof state === "object"
      ? (state as Record<string, unknown>)
      : { status: "ready" };
  const status: BackupProgress["state"] =
    row.status === "restoring" || row.status === "backing_up"
      ? "running"
      : "idle";
  const parsedBackups = (indexRow.backups as unknown[]).map(asBackupSummary);
  if (
    parsedBackups.some((backup) => backup === null) &&
    parsedBackups.length <= 100
  )
    throw new BackupBridgeError(
      "Backup service returned an invalid response.",
      { code: "invalid_response" },
    );
  const backups = parsedBackups
    .filter((backup): backup is BackupSummary => backup !== null)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 100);
  let progress: BackupProgress = {
    state: status,
    message:
      status === "running"
        ? row.status === "backing_up"
          ? "The host is creating a verified workspace backup."
          : "The host is restoring the selected workspace backup."
        : row.status === "failed"
          ? "The previous host restore failed; review its receipt."
          : "No backup job is running.",
    jobId: null,
    startedAt: null,
    finishedAt: null,
  };
  try {
    const receiptNames = (
      await readdir(
        /* turbopackIgnore: true */ (await safePath("receipts")).target,
      )
    ).filter(
      (name) =>
        BACKUP_ID.test(name.replace(/\.json$/, "")) && name.endsWith(".json"),
    );
    const receipts = await Promise.all(
      receiptNames.slice(-100).map(async (name) => {
        try {
          return await readSpoolJson(path.join("receipts", name));
        } catch {
          return null;
        }
      }),
    );
    const latest = receipts
      .filter((receipt): receipt is Record<string, unknown> =>
        Boolean(receipt && typeof receipt === "object"),
      )
      .sort(
        (a, b) =>
          Date.parse(String(b.updatedAt)) - Date.parse(String(a.updatedAt)),
      )[0];
    if (
      latest &&
      typeof latest.jobId === "string" &&
      REQUEST_ID.test(latest.jobId)
    ) {
      progress = {
        state:
          status === "running"
            ? "running"
            : latest.status === "queued"
              ? "queued"
              : latest.status === "verified"
                ? "succeeded"
                : latest.status === "failed"
                  ? "failed"
                  : "idle",
        message:
          status === "running"
            ? row.status === "backing_up"
              ? "The host is creating a verified workspace backup."
              : "The host is restoring the selected workspace backup."
            : latest.status === "failed"
              ? "The host backup job failed."
              : latest.status === "verified"
                ? "The host backup job completed."
                : "The host backup job is queued.",
        jobId: latest.jobId,
        startedAt: validDate(latest.updatedAt) ? latest.updatedAt : null,
        finishedAt:
          latest.status === "verified" || latest.status === "failed"
            ? validDate(latest.updatedAt)
              ? latest.updatedAt
              : null
            : null,
      };
    }
  } catch {
    // Receipts are optional progress detail; the verified index/state remain authoritative.
  }
  return {
    backups: backups as BackupSummary[],
    progress,
    capabilities: {
      canCreate: status !== "running" && row.status !== "failed",
      canRestore:
        status !== "running" &&
        row.status !== "failed" &&
        Boolean(expectedPassphraseHash()),
    },
  };
}

export async function enqueueBackupJob(input: {
  type: BackupJobType;
  backupId?: string;
}): Promise<BackupJobReceipt> {
  if (
    input.type === "restore_backup" &&
    (!input.backupId || !BACKUP_ID.test(input.backupId))
  )
    throw new BackupBridgeError("Choose a valid backup first.", {
      status: 400,
    });
  if (input.type === "restore_backup") {
    const snapshot = await getBackupSnapshot();
    if (!snapshot.backups.some(({ id }) => id === input.backupId))
      throw new BackupBridgeError(
        "That verified backup is no longer available.",
        { status: 409 },
      );
  }
  const requestId = await writeRequest(input);
  return {
    accepted: true,
    jobId: requestId,
    type: input.type,
    backupId: input.backupId ?? null,
    progress: {
      state: "queued",
      message: "The backup job is queued on the host.",
      jobId: requestId,
      startedAt: null,
      finishedAt: null,
    },
  };
}

function expectedPassphraseHash() {
  const value =
    process.env.MOMENTUM_BACKUP_OPERATOR_PASSPHRASE_SHA256?.trim().toLowerCase();
  return value && SHA256.test(value) ? value : null;
}

/** Compare the submitted passphrase without ever writing or forwarding it. */
export function verifyBackupOperatorPassphrase(passphrase: unknown) {
  if (
    typeof passphrase !== "string" ||
    passphrase.length === 0 ||
    passphrase.length > 256
  )
    return false;
  const expected = expectedPassphraseHash();
  if (!expected) return false;
  const actual = createHash("sha256").update(passphrase, "utf8").digest();
  const wanted = Buffer.from(expected, "hex");
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

export function isValidBackupId(value: unknown): value is string {
  return typeof value === "string" && BACKUP_ID.test(value);
}

/** Guard the private Settings endpoint. Caddy injects the transport marker. */
export function rejectUntrustedBackupRequest(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  const configuredOrigin = process.env.MOMENTUM_HTTPS_ORIGIN?.trim();
  const transportToken = process.env.MOMENTUM_BACKUP_PROXY_TOKEN?.trim();
  const directOrigin = host ? `${url.protocol}//${host}` : null;
  const allowedOrigins = new Set(
    [directOrigin, configuredOrigin].filter((value): value is string =>
      Boolean(value),
    ),
  );
  if (
    request.headers.get("sec-fetch-site") === "cross-site" ||
    (origin !== null && !allowedOrigins.has(origin))
  )
    return Response.json(
      { error: "This private settings action is not allowed." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  if (process.env.NODE_ENV === "production") {
    // Do not trust Request.url or forwarded-proto: direct HTTP clients can forge both.
    if (
      !transportToken ||
      request.headers.get("x-momentum-backup-transport") !== transportToken
    )
      return Response.json(
        { error: "This private settings action is not allowed." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    if (
      !configuredOrigin ||
      !configuredOrigin.startsWith("https://") ||
      (request.method === "POST" && origin !== configuredOrigin)
    )
      return Response.json(
        { error: "Backup settings require the private HTTPS address." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
  }
}
