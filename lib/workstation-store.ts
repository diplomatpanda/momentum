import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { CODEX_WORKSTATION_MODEL, CURSOR_WORKSTATION_MODEL } from "./harness";
import { SUPPORTED_RUN_KINDS } from "./supported-run-kinds";
import { WORKSTATION_RELAY_PROTOCOL } from "./workstation-relay";
import type {
  RelayAdapter,
  RelayAssignment,
  RelayEvent,
  RelayTerminalResult,
} from "./workstation-relay";

type Fence = { requestId: string; runId: string; executionKey: string };
type Lease = Fence & { leaseToken: string };
type Dispatch = Fence & {
  runnerId: string;
  adapterId: string;
  model: string;
  version: string;
  input: Record<string, unknown>;
};

export class RelayConflict extends Error {}

function configured(adapter: RelayAdapter) {
  if (adapter.id === "fixture")
    return (
      process.env.MOMENTUM_ALLOW_RELAY_FIXTURES === "1" &&
      adapter.model === "fixture/workstation" &&
      adapter.version === "fixture-1"
    );
  if (process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE !== "1") return false;
  if (adapter.id === "codex")
    return (
      adapter.model === CODEX_WORKSTATION_MODEL &&
      adapter.version === process.env.MOMENTUM_CODEX_CLI_VERSION
    );
  return (
    adapter.id === "cursor" &&
    adapter.model === CURSOR_WORKSTATION_MODEL &&
    adapter.version === process.env.MOMENTUM_CURSOR_CLI_VERSION
  );
}

function findAdapter(adapters: RelayAdapter[], adapterId: string) {
  return adapters.find(
    (item) => item.id === adapterId && item.available && configured(item),
  );
}

export async function registerWorkstation(
  sql: Sql,
  runnerId: string,
  name: string,
  protocolVersion: string,
  adapters: RelayAdapter[],
) {
  await sql`INSERT INTO workstation_runners(runner_id,name,protocol_version,adapters,status,last_seen_at)
    VALUES(${runnerId},${name},${protocolVersion},${JSON.stringify(adapters.filter(configured))}::text::jsonb,'online',now())
    ON CONFLICT(runner_id) DO UPDATE SET name=EXCLUDED.name,protocol_version=EXCLUDED.protocol_version,
      adapters=EXCLUDED.adapters,status='online',last_seen_at=now(),updated_at=now()`;
  return { ok: true as const, runnerId };
}

export async function readAvailability(
  sql: Sql,
  runnerId: string,
  adapterId: string,
) {
  const [runner] = await sql<{ adapters: RelayAdapter[] }[]>`
    SELECT adapters FROM workstation_runners WHERE runner_id=${runnerId}
      AND protocol_version=${WORKSTATION_RELAY_PROTOCOL}
      AND status='online' AND last_seen_at > now()-interval '8 seconds'`;
  const adapter = runner?.adapters.find(
    (item) => item.id === adapterId && configured(item),
  );
  if (adapter?.available) return { available: true as const, adapter };
  return { available: false as const, reasonCode: adapter?.reasonCode };
}

export async function enqueueWorkstationRequest(sql: Sql, input: Dispatch) {
  const connection = await readAvailability(
    sql,
    input.runnerId,
    input.adapterId,
  );
  if (
    !connection.available ||
    connection.adapter.model !== input.model ||
    connection.adapter.version !== input.version
  )
    throw new RelayConflict("The workstation model is unavailable.");
  const inserted = await sql`INSERT INTO workstation_requests
    (request_id,run_id,execution_key,runner_id,adapter_id,model,runtime_version,payload,state)
    SELECT ${input.requestId},id,execution_key,${input.runnerId},adapter_id,model,harness_version,${JSON.stringify(input.input)}::text::jsonb,'queued'
    FROM agent_runs
    WHERE id=${input.runId} AND execution_key=${input.executionKey} AND native_session_id=${input.requestId}
      AND adapter_id=${input.adapterId} AND model=${input.model} AND harness_version=${input.version}
      AND status='running' AND cancellation_requested_at IS NULL AND next_step_at>now()
    ON CONFLICT(request_id) DO NOTHING`;
  if (inserted.count === 0) {
    const [existing] =
      await sql`SELECT request_id FROM workstation_requests WHERE request_id=${input.requestId}
      AND run_id=${input.runId} AND execution_key=${input.executionKey} AND runner_id=${input.runnerId}`;
    if (!existing) throw new RelayConflict("The run execution fence expired.");
  }
}

async function expireWorkstationLeases(sql: Sql, runnerId: string) {
  await sql`UPDATE workstation_requests SET state='cancel_requested',payload='{}'::jsonb,updated_at=now()
    WHERE runner_id=${runnerId} AND state IN ('leased','running')
      AND lease_expires_at <= now()`;
}

export async function claimWorkstationRequest(
  sql: Sql,
  runnerId: string,
): Promise<RelayAssignment | null> {
  return sql.begin(async (tx) => {
    const [runner] = await tx<{ adapters: RelayAdapter[] }[]>`
      SELECT adapters FROM workstation_runners WHERE runner_id=${runnerId} AND status='online'
        AND protocol_version=${WORKSTATION_RELAY_PROTOCOL}
        AND last_seen_at > now()-interval '8 seconds' FOR UPDATE`;
    if (!runner) return null;
    await expireWorkstationLeases(tx, runnerId);
    const [unsupportedActive] = await tx`
      SELECT id FROM agent_runs
      WHERE owner_key='local'
        AND (status='running' OR cleanup_pending)
        AND run_kind NOT IN (${SUPPORTED_RUN_KINDS[0]},${SUPPORTED_RUN_KINDS[1]})
      LIMIT 1
    `;
    if (unsupportedActive) return null;
    const [row] = await tx`
      SELECT w.request_id,w.run_id,w.execution_key,w.adapter_id,w.model,w.runtime_version,w.payload
      FROM workstation_requests w JOIN agent_runs r ON r.id=w.run_id
      WHERE w.runner_id=${runnerId} AND w.state='queued' AND r.status='running'
        AND r.run_kind IN (${SUPPORTED_RUN_KINDS[0]},${SUPPORTED_RUN_KINDS[1]})
        AND r.execution_key=w.execution_key AND r.next_step_at>now() AND r.cancellation_requested_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM workstation_requests a WHERE a.runner_id=w.runner_id
          AND a.state IN ('leased','running','cancel_requested'))
      ORDER BY w.created_at,w.request_id LIMIT 1 FOR UPDATE OF w FOR SHARE OF r`;
    if (!row) return null;
    if (
      runner.adapters.some(
        (item) =>
          item.id === row.adapter_id &&
          item.model === row.model &&
          item.version === row.runtime_version &&
          !item.available &&
          item.reasonCode === "sandbox" &&
          configured(item),
      )
    ) {
      await tx`UPDATE workstation_requests SET state='blocked',payload='{}'::jsonb,finished_at=now(),updated_at=now()
        WHERE request_id=${row.request_id}`;
      return null;
    }
    const adapter = findAdapter(runner.adapters, row.adapter_id);
    if (
      adapter?.model !== row.model ||
      adapter?.version !== row.runtime_version
    )
      return null;
    const leaseToken = randomUUID();
    await tx`UPDATE workstation_requests SET state='leased',lease_token=${leaseToken},
      lease_expires_at=now()+interval '8 seconds',updated_at=now(),payload='{}'::jsonb
      WHERE request_id=${row.request_id}`;
    return {
      requestId: row.request_id,
      runId: row.run_id,
      executionKey: row.execution_key,
      adapterId: row.adapter_id,
      model: row.model,
      runtimeVersion: row.runtime_version,
      leaseToken,
      input: row.payload,
    };
  });
}

async function withLease<T>(
  sql: Sql,
  runnerId: string,
  lease: Lease,
  use: (
    tx: Sql,
    requestId: string,
    state: string,
    adapterId: string,
  ) => Promise<T>,
) {
  return sql.begin(async (tx) => {
    const [row] = await tx`
      SELECT w.id, w.state, w.adapter_id, w.model, w.runtime_version, wr.adapters
      FROM workstation_requests w JOIN agent_runs r ON r.id=w.run_id
      JOIN workstation_runners wr ON wr.runner_id=w.runner_id
      WHERE w.request_id=${lease.requestId} AND w.run_id=${lease.runId}
        AND w.runner_id=${runnerId} AND w.lease_token=${lease.leaseToken} AND w.execution_key=${lease.executionKey}
        AND w.state IN ('leased','running') AND w.lease_expires_at>now() AND r.execution_key=w.execution_key
        AND r.run_kind IN (${SUPPORTED_RUN_KINDS[0]},${SUPPORTED_RUN_KINDS[1]})
        AND r.status='running' AND r.next_step_at>now() AND r.cancellation_requested_at IS NULL
      FOR UPDATE OF w FOR SHARE OF r`;
    const adapter = row && findAdapter(row.adapters, row.adapter_id);
    if (
      !row ||
      adapter?.model !== row.model ||
      adapter?.version !== row.runtime_version
    )
      throw new RelayConflict("The workstation lease is no longer valid.");
    return use(tx, row.id, row.state, row.adapter_id);
  });
}

export async function beginWorkstationExecution(
  sql: Sql,
  runnerId: string,
  lease: Lease,
) {
  await withLease(sql, runnerId, lease, async (tx, id, state) => {
    if (state !== "leased")
      throw new RelayConflict("The workstation dispatch already began.");
    await tx`UPDATE workstation_requests SET state='running',
      lease_expires_at=now()+interval '8 seconds',updated_at=now() WHERE id=${id}`;
  });
}

export async function renewWorkstationLease(
  sql: Sql,
  runnerId: string,
  lease: Lease,
) {
  await withLease(sql, runnerId, lease, async (tx, id) => {
    await tx`UPDATE workstation_requests SET lease_expires_at=now()+interval '8 seconds',updated_at=now() WHERE id=${id}`;
  });
}

export async function appendWorkstationEvent(
  sql: Sql,
  runnerId: string,
  event: RelayEvent,
) {
  return withLease(sql, runnerId, event, async (tx, id, state, adapterId) => {
    if (state !== "running" && adapterId !== "fixture")
      throw new RelayConflict("The workstation dispatch has not begun.");
    const inserted =
      await tx`INSERT INTO workstation_events(request_id,sequence,event_type,native_session_id)
      VALUES(${id},${event.sequence},${event.type},${event.nativeSessionId ?? null})
      ON CONFLICT(request_id,sequence) DO NOTHING`;
    await tx`UPDATE workstation_requests SET state='running',updated_at=now() WHERE id=${id}`;
    return { ok: true as const, duplicate: inserted.count === 0 };
  });
}

export async function finishWorkstationRequest(
  sql: Sql,
  runnerId: string,
  result: RelayTerminalResult,
) {
  await withLease(sql, runnerId, result, async (tx, id, state, adapterId) => {
    if (result.status === "completed" && adapterId !== "fixture") {
      const [events] = await tx`SELECT
        count(*) FILTER (WHERE event_type='started')::int AS started,
        count(*) FILTER (WHERE event_type='finished')::int AS finished,
        min(sequence) FILTER (WHERE event_type='started') AS start_sequence,
        max(sequence) FILTER (WHERE event_type='finished') AS finish_sequence
        FROM workstation_events WHERE request_id=${id}`;
      if (
        state !== "running" ||
        !result.nativeSessionId ||
        events.started !== 1 ||
        events.finished !== 1 ||
        events.start_sequence >= events.finish_sequence
      )
        throw new RelayConflict(
          "The workstation result lacks verified execution events.",
        );
    }
    await tx`UPDATE workstation_requests SET state=${result.status},native_session_id=${result.nativeSessionId ?? null},
      result=${JSON.stringify({ artifactBody: result.artifactBody })}::text::jsonb,finished_at=now(),updated_at=now()
      WHERE id=${id}`;
  });
  return { ok: true as const };
}

export async function readProgressOutcome(sql: Sql, fence: Fence) {
  const [request] = await sql`SELECT id,state,result,
      (state IN ('leased','running','cancel_requested','cancelled') AND
       lease_expires_at <= COALESCE(finished_at,now())) AS lease_expired
    FROM workstation_requests WHERE request_id=${fence.requestId}
    AND run_id=${fence.runId} AND execution_key=${fence.executionKey}`;
  if (!request) return null;
  const events =
    await sql`SELECT sequence,event_type AS type FROM workstation_events WHERE request_id=${request.id} ORDER BY sequence`;
  return { request, events };
}

export async function acknowledgeWorkstationOutcome(
  sql: Sql,
  requestId: string,
) {
  await sql`UPDATE workstation_requests w SET payload='{}'::jsonb,result=NULL FROM agent_runs r
    WHERE w.request_id=${requestId} AND w.run_id=r.id AND NOT r.cleanup_pending
    AND r.status IN ('completed','failed','cancelled','blocked')
    AND w.state IN ('completed','failed','cancelled','blocked')`;
}

export async function clearSettledWorkstationResults(
  sql: Sql,
  runnerId: string,
) {
  await sql`UPDATE workstation_requests SET payload='{}'::jsonb,result=NULL
    WHERE id IN (
      SELECT w.id FROM workstation_requests w JOIN agent_runs r ON r.id=w.run_id
      WHERE w.runner_id=${runnerId} AND (w.result IS NOT NULL OR w.payload <> '{}'::jsonb)
        AND w.state IN ('completed','failed','cancelled','blocked') AND NOT r.cleanup_pending
        AND r.status IN ('completed','failed','cancelled','blocked')
      ORDER BY w.created_at LIMIT 25
    )`;
}

export async function requestWorkstationCancellation(
  sql: Sql,
  requestId: string,
) {
  await sql`UPDATE workstation_requests SET state=CASE
    WHEN state='queued' OR (state='leased' AND adapter_id<>'fixture') THEN 'cancelled' ELSE 'cancel_requested' END,
    payload='{}'::jsonb,updated_at=now() WHERE request_id=${requestId} AND state IN ('queued','leased','running')`;
}

export async function confirmWorkstationCleanup(
  sql: Sql,
  runnerId: string,
  lease: Lease,
) {
  const changed =
    await sql`UPDATE workstation_requests SET state='cancelled',finished_at=now(),updated_at=now()
    WHERE request_id=${lease.requestId} AND runner_id=${runnerId} AND lease_token=${lease.leaseToken}
      AND run_id=${lease.runId} AND execution_key=${lease.executionKey}
      AND state IN ('leased','running','cancel_requested')`;
  if (changed.count === 0) {
    const [old] =
      await sql`SELECT id FROM workstation_requests WHERE request_id=${lease.requestId}
      AND runner_id=${runnerId} AND lease_token=${lease.leaseToken}
      AND run_id=${lease.runId} AND execution_key=${lease.executionKey}
      AND state IN ('completed','failed','cancelled','blocked')`;
    if (!old)
      throw new RelayConflict("The cleanup request is no longer valid.");
  }
}

export async function heartbeatWorkstation(sql: Sql, runnerId: string) {
  await expireWorkstationLeases(sql, runnerId);
  await sql`UPDATE workstation_runners SET last_seen_at=now() WHERE runner_id=${runnerId} AND status='online'`;
  const [cancel] =
    await sql`SELECT request_id FROM workstation_requests WHERE runner_id=${runnerId}
    AND state='cancel_requested' ORDER BY updated_at LIMIT 1`;
  return cancel?.request_id as string | undefined;
}
