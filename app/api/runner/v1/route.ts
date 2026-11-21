import { timingSafeEqual } from "node:crypto";
import {
  appendWorkstationEvent,
  beginWorkstationExecution,
  claimWorkstationRequest,
  confirmWorkstationCleanup,
  finishWorkstationRequest,
  heartbeatWorkstation,
  registerWorkstation,
  RelayConflict,
  renewWorkstationLease,
} from "../../../../lib/workstation-store";
import { getDb } from "../../../../lib/db/client";
import {
  isRecord,
  isRunnerId,
  validateAdapters,
  validateEvent,
  validateFence,
  validateTerminalResult,
  WORKSTATION_RELAY_MAX_BODY_BYTES,
  WORKSTATION_RELAY_PROTOCOL,
} from "../../../../lib/workstation-relay";

export const dynamic = "force-dynamic";

function authorized(request: Request) {
  const expected = process.env.MOMENTUM_WORKSTATION_RUNNER_TOKEN?.trim();
  const actual = request.headers
    .get("authorization")
    ?.match(/^Bearer ([\x21-\x7e]+)$/i)?.[1];
  if (!expected || !actual || expected.length < 32) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("relay request body is missing");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > WORKSTATION_RELAY_MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error("relay request is too large");
    }
    chunks.push(part.value);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("relay request must be an object");
  return parsed;
}

export async function GET() {
  return Response.json({
    ok: true,
    protocolVersion: WORKSTATION_RELAY_PROTOCOL,
  });
}

export async function POST(request: Request) {
  if (!authorized(request))
    return Response.json(
      { error: "Runner authentication failed." },
      { status: 401 },
    );
  let input: Record<string, unknown>;
  try {
    input = await body(request);
  } catch {
    return Response.json(
      {
        error: "Invalid relay request.",
      },
      { status: 400 },
    );
  }
  const action = input.action;
  const runnerId = input.runnerId;
  if (
    !isRunnerId(runnerId) ||
    runnerId !== process.env.MOMENTUM_WORKSTATION_RUNNER_ID?.trim()
  )
    return Response.json(
      { error: "The workstation is not enrolled." },
      { status: 403 },
    );
  try {
    if (action === "heartbeat") {
      if (
        typeof input.name !== "string" ||
        !input.name.trim() ||
        input.name.length > 160 ||
        typeof input.protocolVersion !== "string"
      )
        throw new Error("runnerId, name, and protocolVersion are required");
      if (input.protocolVersion !== WORKSTATION_RELAY_PROTOCOL)
        throw new Error("unsupported relay protocol version");
      const adapters = validateAdapters(input.adapters);
      return Response.json(
        await registerWorkstation(
          getDb().sql,
          runnerId,
          input.name,
          input.protocolVersion,
          adapters,
        ),
      );
    }
    if (action === "poll") {
      const cancelRequestId = await heartbeatWorkstation(getDb().sql, runnerId);
      const assignment = await claimWorkstationRequest(getDb().sql, runnerId);
      return Response.json({
        ok: true,
        assignment,
        ...(cancelRequestId ? { cancelRequestId } : {}),
      });
    }
    if (action === "event") {
      const event = validateEvent(input);
      return Response.json(
        await appendWorkstationEvent(getDb().sql, runnerId, event),
      );
    }
    if (action === "renew") {
      await renewWorkstationLease(getDb().sql, runnerId, validateFence(input));
      await heartbeatWorkstation(getDb().sql, runnerId);
      return Response.json({ ok: true });
    }
    if (action === "begin") {
      await beginWorkstationExecution(
        getDb().sql,
        runnerId,
        validateFence(input),
      );
      return Response.json({ ok: true });
    }
    if (action === "cleanup") {
      await confirmWorkstationCleanup(
        getDb().sql,
        runnerId,
        validateFence(input),
      );
      return Response.json({ ok: true });
    }
    if (action === "result") {
      return Response.json(
        await finishWorkstationRequest(
          getDb().sql,
          runnerId,
          validateTerminalResult(input),
        ),
      );
    }
    throw new Error("unsupported relay action");
  } catch (error) {
    const stale = error instanceof RelayConflict;
    return Response.json(
      {
        error: stale ? error.message : "The workstation request was rejected.",
      },
      { status: stale ? 409 : 400 },
    );
  }
}
