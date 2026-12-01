import { readJsonBody } from "../../../../lib/db/http";
import {
  BackupBridgeError,
  enqueueBackupJob,
  getBackupSnapshot,
  isValidBackupId,
  rejectUntrustedBackupRequest,
  verifyBackupOperatorPassphrase,
} from "../../../../lib/backup-bridge";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

function errorResponse(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: noStore });
}

function bridgeError(error: unknown) {
  if (error instanceof BackupBridgeError) {
    return errorResponse(error.message, error.status);
  }
  return errorResponse("Backup service is unavailable. Try again later.", 503);
}

export async function GET(request: Request) {
  const denied = rejectUntrustedBackupRequest(request);
  if (denied) return denied;
  try {
    return Response.json(await getBackupSnapshot(), { headers: noStore });
  } catch (error) {
    return bridgeError(error);
  }
}

type BackupMutation =
  | { action: "create"; confirmCreate: true }
  | {
      action: "restore";
      backupId: string;
      confirmBackupId: string;
      operatorPassphrase: string;
    };

function parseMutation(value: unknown): BackupMutation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (body.action === "create" && body.confirmCreate === true)
    return { action: "create", confirmCreate: true };
  if (
    body.action === "restore" &&
    isValidBackupId(body.backupId) &&
    body.confirmBackupId === body.backupId &&
    typeof body.operatorPassphrase === "string" &&
    body.operatorPassphrase.length > 0 &&
    body.operatorPassphrase.length <= 256
  )
    return {
      action: "restore",
      backupId: body.backupId,
      confirmBackupId: body.confirmBackupId,
      operatorPassphrase: body.operatorPassphrase,
    };
  return null;
}

export async function POST(request: Request) {
  const denied = rejectUntrustedBackupRequest(request);
  if (denied) return denied;
  const json = await readJsonBody(request, 16 * 1024);
  if (json instanceof Response) return json;
  const mutation = parseMutation(json);
  if (!mutation)
    return errorResponse("Confirm the requested backup action first.", 400);

  if (
    mutation.action === "restore" &&
    !verifyBackupOperatorPassphrase(mutation.operatorPassphrase)
  )
    return errorResponse("The operator passphrase was not accepted.", 403);

  try {
    const receipt = await enqueueBackupJob(
      mutation.action === "create"
        ? { type: "create_backup" }
        : { type: "restore_backup", backupId: mutation.backupId },
    );
    return Response.json(receipt, { status: 202, headers: noStore });
  } catch (error) {
    return bridgeError(error);
  }
}
