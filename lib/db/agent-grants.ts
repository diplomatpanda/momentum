import "server-only";

import {
  CAPABILITIES,
  CAPABILITY_IDS,
  capabilityReason,
  isCapabilityId,
  simulationCapabilities,
  type CapabilityId,
} from "../agent-policy";
import { getDb } from "./client";
import { getHarnessAvailability } from "./harnesses";

export const SIMULATION_SCOPE: readonly CapabilityId[] = [
  "read_library",
  "write_draft",
];

export type AgentGrant = {
  capabilityId: CapabilityId;
  requested: boolean;
  effective: boolean;
  available: boolean;
  reason: string;
  approvalRequired: boolean;
};

export type AgentGrantsResponse = {
  liveHarness: string | null;
  agent: { id: string; version: number };
  requested: CapabilityId[];
  scoped: CapabilityId[];
  effective: CapabilityId[];
  grants: AgentGrant[];
};

export class AgentNotFoundError extends Error {
  constructor() {
    super("Companion not found.");
    this.name = "AgentNotFoundError";
  }
}

export class AgentGrantConflictError extends Error {
  constructor(readonly currentVersion: number) {
    super("Companion changed. Review its permissions and try again.");
    this.name = "AgentGrantConflictError";
  }
}

export class AgentGrantInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentGrantInputError";
  }
}

type GrantRow = { capability_id: string; enabled: boolean };
type AgentRow = { id: string; version: number; enabled: boolean };

function buildResponse(
  agent: AgentRow,
  rows: readonly GrantRow[],
  liveHarness: string | null,
): AgentGrantsResponse {
  const requested = new Set(
    rows
      .filter(
        (row) =>
          row.enabled &&
          row.capability_id !== "read_people" &&
          isCapabilityId(row.capability_id),
      )
      .map((row) => row.capability_id),
  );
  const effective = agent.enabled
    ? simulationCapabilities([...requested], SIMULATION_SCOPE)
    : [];
  return {
    liveHarness,
    agent: { id: agent.id, version: agent.version },
    requested: CAPABILITY_IDS.filter(
      (id) => id !== "read_people" && requested.has(id),
    ),
    scoped: [...SIMULATION_SCOPE],
    effective,
    grants: CAPABILITIES.filter(
      (capability) => capability.id !== "read_people",
    ).map((capability) => {
      const isRequested = requested.has(capability.id);
      const inScope = SIMULATION_SCOPE.includes(capability.id);
      return {
        capabilityId: capability.id,
        requested: isRequested,
        effective: effective.includes(capability.id),
        available: agent.enabled && capability.simulationAvailable && inScope,
        reason: agent.enabled
          ? capabilityReason(capability, isRequested, inScope)
          : "This companion is disabled.",
        approvalRequired: capability.approvalRequired,
      };
    }),
  };
}

async function availableHarness(sql: ReturnType<typeof getDb>["sql"]) {
  const { harnesses } = await getHarnessAvailability(sql);
  return (
    harnesses.find(({ simulated, available }) => !simulated && available)
      ?.name ?? null
  );
}

async function readWithin(
  sql: ReturnType<typeof getDb>["sql"],
  agentId: string,
): Promise<AgentGrantsResponse> {
  const agents = await sql<AgentRow[]>`
    SELECT id, version, enabled
    FROM agents
    WHERE id = ${agentId}::uuid AND owner_key = 'local' AND template_id <> 'movement'
  `;
  const agent = agents[0];
  if (!agent) throw new AgentNotFoundError();
  const rows = await sql<GrantRow[]>`
    SELECT capability_id, enabled
    FROM agent_grants
    WHERE agent_id = ${agentId}::uuid
  `;
  return buildResponse(agent, rows, await availableHarness(sql));
}

export async function getAgentGrants(agentId: string) {
  return getDb().sql.begin("isolation level repeatable read read only", (tx) =>
    readWithin(tx, agentId),
  );
}

export async function setAgentGrant({
  agentId,
  capabilityId,
  enabled,
  expectedVersion,
}: {
  agentId: string;
  capabilityId: unknown;
  enabled: unknown;
  expectedVersion: unknown;
}) {
  if (!isCapabilityId(capabilityId)) {
    throw new AgentGrantInputError("Unknown capability.");
  }
  if (capabilityId === "read_people") {
    throw new AgentGrantInputError(
      "Read selected People context is available only to Movement Guide.",
    );
  }
  if (typeof enabled !== "boolean") {
    throw new AgentGrantInputError("enabled must be a boolean.");
  }
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    throw new AgentGrantInputError("version must be a positive integer.");
  }

  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const agents = await tx<AgentRow[]>`
      SELECT id, version, enabled
      FROM agents
      WHERE id = ${agentId}::uuid AND owner_key = 'local' AND template_id <> 'movement'
      FOR UPDATE
    `;
    const agent = agents[0];
    if (!agent) throw new AgentNotFoundError();
    if (agent.version !== expectedVersion) {
      throw new AgentGrantConflictError(agent.version);
    }

    const current = await tx<{ enabled: boolean }[]>`
      SELECT enabled
      FROM agent_grants
      WHERE agent_id = ${agentId}::uuid AND capability_id = ${capabilityId}
    `;
    if (current[0]?.enabled !== enabled) {
      await tx`
        INSERT INTO agent_grants (agent_id, capability_id, enabled)
        VALUES (${agentId}::uuid, ${capabilityId}, ${enabled})
        ON CONFLICT (agent_id, capability_id)
        DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()
      `;
      await tx`
        UPDATE agents
        SET version = version + 1, updated_at = now()
        WHERE id = ${agentId}::uuid AND owner_key = 'local'
      `;
      agent.version += 1;
    }

    const rows = await tx<GrantRow[]>`
      SELECT capability_id, enabled
      FROM agent_grants
      WHERE agent_id = ${agentId}::uuid
    `;
    return buildResponse(agent, rows, await availableHarness(tx));
  });
}
