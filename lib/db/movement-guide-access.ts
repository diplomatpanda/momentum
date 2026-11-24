import { getDb } from "./client";

export class MovementGuideAccessInputError extends Error {
  readonly status = 400;
}

export class MovementGuideAccessConflictError extends Error {
  readonly status = 409;
  constructor(readonly currentVersion: number) {
    super("Movement changed. Refresh Guide access and try again.");
  }
}

export class MovementGuideUnavailableError extends Error {
  readonly status = 404;
  constructor() {
    super("Movement Guide is unavailable.");
  }
}

type AccessRow = { id: string; version: number; enabled: boolean };

async function readAccess(tx: ReturnType<typeof getDb>["sql"]) {
  const [agent] = await tx<AccessRow[]>`
    SELECT id,version,enabled
    FROM agents
    WHERE owner_key='local' AND template_id='movement'
    ORDER BY id
    LIMIT 1
  `;
  if (!agent) throw new MovementGuideUnavailableError();
  const [grant] = await tx<{ enabled: boolean }[]>`
    SELECT enabled FROM agent_grants
    WHERE agent_id=${agent.id} AND capability_id='read_people'
  `;
  return {
    agent: { id: String(agent.id), version: Number(agent.version) },
    capabilityId: "read_people" as const,
    enabled: Boolean(grant?.enabled),
  };
}

export async function getMovementGuidePeopleAccess() {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", (tx) =>
    readAccess(tx),
  );
}

export async function setMovementGuidePeopleAccess(input: {
  enabled: unknown;
  expectedVersion: unknown;
}) {
  if (typeof input.enabled !== "boolean")
    throw new MovementGuideAccessInputError("enabled must be a boolean.");
  if (
    typeof input.expectedVersion !== "number" ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 1
  )
    throw new MovementGuideAccessInputError(
      "version must be a positive integer.",
    );
  const enabled = input.enabled as boolean;
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [agent] = await tx<AccessRow[]>`
      SELECT id,version,enabled
      FROM agents
      WHERE owner_key='local' AND template_id='movement'
      ORDER BY id
      LIMIT 1
      FOR UPDATE
    `;
    if (!agent) throw new MovementGuideUnavailableError();
    if (Number(agent.version) !== input.expectedVersion)
      throw new MovementGuideAccessConflictError(Number(agent.version));
    const [current] = await tx<{ enabled: boolean }[]>`
      SELECT enabled FROM agent_grants
      WHERE agent_id=${agent.id} AND capability_id='read_people'
    `;
    if (Boolean(current?.enabled) !== enabled) {
      await tx`
        INSERT INTO agent_grants (agent_id,capability_id,enabled)
        VALUES (${agent.id},'read_people',${enabled})
        ON CONFLICT (agent_id,capability_id)
        DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=now()
      `;
      await tx`
        UPDATE agents SET version=version+1,updated_at=now()
        WHERE id=${agent.id} AND owner_key='local'
      `;
      agent.version = Number(agent.version) + 1;
    }
    return {
      ...(await readAccess(tx)),
      changed: Boolean(current?.enabled) !== enabled,
    };
  });
}
