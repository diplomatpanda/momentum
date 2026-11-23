import { createHash } from "node:crypto";
import { getDb } from "./client";
import {
  insertProjectTx,
  insertQuestTx,
  type TemplateProvenance,
} from "./workspace";
import { WorkspaceError } from "../workspace";

type Row = Record<string, unknown>;
type Tx = ReturnType<typeof getDb>["sql"];

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OWNER = /^[A-Za-z0-9:_-]{1,64}$/;

export type TemplateMode = "project" | "quest";
export type TemplateQuestFields = {
  title: string;
  notes: string;
  estimateMinutes: number | null;
  blockedReason: string | null;
};
export type ProjectTemplate = {
  id: string;
  ownerKey: string;
  requestId: string;
  name: string;
  description: string;
  version: number;
  quests: Array<
    TemplateQuestFields & { id: string; position: number; version: number }
  >;
};
export type QuestTemplate = TemplateQuestFields & {
  id: string;
  ownerKey: string;
  requestId: string;
  projectTemplateId: string | null;
  position: number;
  version: number;
};

export type CreateProjectTemplateInput = {
  ownerKey?: string;
  requestId: string;
  name: string;
  description?: string;
  quests?: TemplateQuestFields[];
};
export type CreateQuestTemplateInput = TemplateQuestFields & {
  ownerKey?: string;
  requestId: string;
  projectTemplateId?: string | null;
  position?: number;
};

export type TemplateReferenceInput = {
  mode: TemplateMode;
  templateId: string;
  templateVersion: number;
  targetProjectId?: string | null;
  targetProjectVersion?: number | null;
};

export type ApplyTemplateInput = TemplateReferenceInput & {
  ownerKey?: string;
  requestId: string;
  projectRequestId?: string;
  questRequestIds: string[];
};

function owner(value = "local") {
  if (!OWNER.test(value))
    throw new WorkspaceError("Invalid template owner.", 400);
  return value;
}

function id(value: string, label: string) {
  if (!UUID.test(value)) throw new WorkspaceError(`Invalid ${label}.`, 400);
  return value;
}

function text(value: string | undefined | null, label: string, max: number) {
  const result = String(value ?? "").trim();
  if (!result || result.length > max)
    throw new WorkspaceError(`Provide a valid template ${label}.`, 400);
  return result;
}

function optionalText(value: string | undefined | null, max: number) {
  const result = String(value ?? "").trim();
  if (result.length > max)
    throw new WorkspaceError("Template text is too long.", 400);
  return result || null;
}

function estimate(value: number | null | undefined) {
  if (value == null) return null;
  if (!Number.isInteger(value) || value < 1 || value > 2147483647)
    throw new WorkspaceError("Provide a valid template estimate.", 400);
  return value;
}

function questFields(input: Partial<TemplateQuestFields>): TemplateQuestFields {
  return {
    title: text(input.title, "quest title", 200),
    notes: String(input.notes ?? ""),
    estimateMinutes: estimate(input.estimateMinutes),
    blockedReason: optionalText(input.blockedReason, 1000),
  };
}

function questTemplate(row: Row): QuestTemplate {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    projectTemplateId: row.project_template_id
      ? String(row.project_template_id)
      : null,
    title: String(row.title),
    notes: String(row.notes ?? ""),
    estimateMinutes:
      row.estimate_minutes == null ? null : Number(row.estimate_minutes),
    blockedReason: row.blocked_reason ? String(row.blocked_reason) : null,
    position: Number(row.position),
    version: Number(row.version),
  };
}

function projectTemplate(row: Row, children: Row[]): ProjectTemplate {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    name: String(row.name),
    description: String(row.description ?? ""),
    version: Number(row.version),
    quests: children.map(questTemplate),
  };
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function payloadHash(payload: unknown) {
  return createHash("sha256").update(stable(payload), "utf8").digest("hex");
}

function provenance(
  idValue: string,
  kind: TemplateMode,
  version: number,
): TemplateProvenance {
  return { id: idValue, kind, version };
}

function validateTargetReference(input: TemplateReferenceInput) {
  if (input.mode === "project" && input.targetProjectId) {
    throw new WorkspaceError("Project templates cannot target a project.", 400);
  }
  if (input.targetProjectVersion != null && !input.targetProjectId) {
    throw new WorkspaceError(
      "A target project version requires a target project.",
      400,
    );
  }
}

function requireTargetProjectVersion(
  currentVersion: number,
  expectedVersion?: number | null,
) {
  if (expectedVersion != null && currentVersion !== expectedVersion)
    throw new WorkspaceError(
      "The target project changed. Review the latest version.",
      409,
    );
}

function requireApplyTargetVersion(input: ApplyTemplateInput) {
  validateTargetReference(input);
  if (input.targetProjectId && input.targetProjectVersion == null) {
    throw new WorkspaceError(
      "Applying to a project requires its current version.",
      400,
    );
  }
}

async function readProjectTemplate(
  tx: Tx,
  ownerKey: string,
  templateId: string,
  version: number,
  lock = false,
) {
  const rows = await tx`
    SELECT * FROM project_templates
    WHERE owner_key=${ownerKey} AND id=${templateId}
    ${lock ? tx`FOR UPDATE` : tx``}
  `;
  if (!rows[0]) throw new WorkspaceError("Project template not found.", 404);
  if (Number(rows[0].version) !== version)
    throw new WorkspaceError(
      "This template changed. Review the latest version.",
      409,
    );
  const children = await tx`
    SELECT * FROM quest_templates
    WHERE owner_key=${ownerKey} AND project_template_id=${templateId}
    ORDER BY position, id
    ${lock ? tx`FOR UPDATE` : tx``}
  `;
  return projectTemplate(rows[0], children);
}

async function readQuestTemplate(
  tx: Tx,
  ownerKey: string,
  templateId: string,
  version: number,
  lock = false,
) {
  const rows = await tx`
    SELECT * FROM quest_templates
    WHERE owner_key=${ownerKey} AND id=${templateId}
    ${lock ? tx`FOR UPDATE` : tx``}
  `;
  if (!rows[0]) throw new WorkspaceError("Quest template not found.", 404);
  if (Number(rows[0].version) !== version)
    throw new WorkspaceError(
      "This template changed. Review the latest version.",
      409,
    );
  return questTemplate(rows[0]);
}

export async function createProjectTemplate(input: CreateProjectTemplateInput) {
  const ownerKey = owner(input.ownerKey);
  const requestId = id(input.requestId, "request ID");
  const name = text(input.name, "name", 200);
  const description = String(input.description ?? "");
  const quests = (input.quests ?? []).map(questFields);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const existing = await tx`
      SELECT * FROM project_templates WHERE owner_key=${ownerKey} AND request_id=${requestId}
    `;
    if (existing[0]) {
      const children = await tx`
        SELECT * FROM quest_templates
        WHERE owner_key=${ownerKey} AND project_template_id=${existing[0].id}
        ORDER BY position, id
      `;
      return projectTemplate(existing[0], children);
    }
    const projectId = crypto.randomUUID();
    const now = new Date().toISOString();
    const inserted = await tx`
      INSERT INTO project_templates
        (id, owner_key, request_id, name, description, created_at, updated_at)
      VALUES (${projectId}, ${ownerKey}, ${requestId}, ${name}, ${description}, ${now}, ${now})
      RETURNING *
    `;
    for (const [position, quest] of quests.entries()) {
      await tx`
        INSERT INTO quest_templates
          (id, owner_key, request_id, project_template_id, title, notes, estimate_minutes, blocked_reason, position, created_at, updated_at)
        VALUES
          (${crypto.randomUUID()}, ${ownerKey}, ${crypto.randomUUID()}, ${projectId}, ${quest.title}, ${quest.notes},
           ${quest.estimateMinutes}, ${quest.blockedReason}, ${position}, ${now}, ${now})
      `;
    }
    const children = await tx`
      SELECT * FROM quest_templates
      WHERE owner_key=${ownerKey} AND project_template_id=${projectId}
      ORDER BY position, id
    `;
    return projectTemplate(inserted[0], children);
  });
}

export async function createQuestTemplate(input: CreateQuestTemplateInput) {
  const ownerKey = owner(input.ownerKey);
  const requestId = id(input.requestId, "request ID");
  const fields = questFields(input);
  const projectTemplateId = input.projectTemplateId
    ? id(input.projectTemplateId, "project template ID")
    : null;
  const position = input.position ?? 0;
  if (!Number.isSafeInteger(position) || position < 0)
    throw new WorkspaceError("Invalid template position.", 400);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const existing = await tx`
      SELECT * FROM quest_templates WHERE owner_key=${ownerKey} AND request_id=${requestId}
    `;
    if (existing[0]) return questTemplate(existing[0]);
    if (projectTemplateId) {
      const parent = await tx`
        SELECT id FROM project_templates WHERE owner_key=${ownerKey} AND id=${projectTemplateId}
      `;
      if (!parent[0])
        throw new WorkspaceError("Project template not found.", 404);
    }
    const now = new Date().toISOString();
    const rows = await tx`
      INSERT INTO quest_templates
        (id, owner_key, request_id, project_template_id, title, notes, estimate_minutes, blocked_reason, position, created_at, updated_at)
      VALUES (${crypto.randomUUID()}, ${ownerKey}, ${requestId}, ${projectTemplateId}, ${fields.title}, ${fields.notes},
        ${fields.estimateMinutes}, ${fields.blockedReason}, ${position}, ${now}, ${now})
      RETURNING *
    `;
    return questTemplate(rows[0]);
  });
}

export async function listProjectTemplates(ownerKeyInput?: string) {
  const ownerKey = owner(ownerKeyInput);
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const rows = await tx`
      SELECT * FROM project_templates
      WHERE owner_key=${ownerKey}
      ORDER BY updated_at DESC, id
    `;
    const templates = [];
    for (const row of rows) {
      const children = await tx`
        SELECT * FROM quest_templates
        WHERE owner_key=${ownerKey} AND project_template_id=${row.id}
        ORDER BY position, id
      `;
      templates.push(projectTemplate(row, children));
    }
    return templates;
  });
}

export async function listQuestTemplates(ownerKeyInput?: string) {
  const ownerKey = owner(ownerKeyInput);
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const rows = await tx`
      SELECT * FROM quest_templates
      WHERE owner_key=${ownerKey} AND project_template_id IS NULL
      ORDER BY updated_at DESC, id
    `;
    return rows.map(questTemplate);
  });
}

export async function previewTemplate(
  input: TemplateReferenceInput & { ownerKey?: string },
) {
  const ownerKey = owner(input.ownerKey);
  const templateId = id(input.templateId, "template ID");
  if (!Number.isSafeInteger(input.templateVersion) || input.templateVersion < 1)
    throw new WorkspaceError("Invalid template version.", 400);
  if (
    input.targetProjectVersion != null &&
    (!Number.isSafeInteger(input.targetProjectVersion) ||
      input.targetProjectVersion < 1)
  )
    throw new WorkspaceError("Invalid target project version.", 400);
  validateTargetReference(input);
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const template =
      input.mode === "project"
        ? await readProjectTemplate(
            tx,
            ownerKey,
            templateId,
            input.templateVersion,
          )
        : await readQuestTemplate(
            tx,
            ownerKey,
            templateId,
            input.templateVersion,
          );
    let target = null;
    if (input.mode === "quest" && input.targetProjectId) {
      const targetId = id(input.targetProjectId, "target project ID");
      const rows = await tx`
        SELECT id, state, version FROM projects WHERE owner_key=${ownerKey} AND id=${targetId}
      `;
      if (!rows[0]) throw new WorkspaceError("Target project not found.", 404);
      if (["archived", "done"].includes(String(rows[0].state)))
        throw new WorkspaceError("Template target project is closed.", 409);
      const currentVersion = Number(rows[0].version);
      requireTargetProjectVersion(currentVersion, input.targetProjectVersion);
      target = {
        id: targetId,
        state: String(rows[0].state),
        version: currentVersion,
      };
    }
    const projectTemplate =
      input.mode === "project" ? (template as ProjectTemplate) : null;
    const questTemplate =
      input.mode === "quest" ? (template as QuestTemplate) : null;
    const quests = projectTemplate ? projectTemplate.quests : [questTemplate!];
    return {
      mode: input.mode,
      template,
      targetProject: target,
      creates: {
        project:
          input.mode === "project"
            ? {
                name: projectTemplate!.name,
                description: projectTemplate!.description,
              }
            : null,
        quests: quests.map(({ id: childId, position, version, ...fields }) => ({
          templateId: childId,
          position,
          templateVersion: version,
          ...fields,
        })),
      },
      warnings: [],
    };
  });
}

function normalizedApply(
  input: ApplyTemplateInput,
  template: ProjectTemplate | QuestTemplate,
) {
  const children =
    input.mode === "project"
      ? (template as ProjectTemplate).quests.map(
          ({
            id: templateId,
            position,
            version,
            title,
            notes,
            estimateMinutes,
            blockedReason,
          }) => ({
            templateId,
            position,
            version,
            title,
            notes,
            estimateMinutes,
            blockedReason,
          }),
        )
      : [
          {
            templateId: template.id,
            position: (template as QuestTemplate).position,
            version: template.version,
            title: (template as QuestTemplate).title,
            notes: (template as QuestTemplate).notes,
            estimateMinutes: (template as QuestTemplate).estimateMinutes,
            blockedReason: (template as QuestTemplate).blockedReason,
          },
        ];
  return {
    mode: input.mode,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    targetProjectId: input.targetProjectId ?? null,
    targetProjectVersion: input.targetProjectVersion ?? null,
    projectRequestId: input.projectRequestId ?? null,
    questRequestIds: input.questRequestIds,
    children,
  };
}

function applyIdentity(input: ApplyTemplateInput) {
  return {
    mode: input.mode,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    targetProjectId: input.targetProjectId ?? null,
    targetProjectVersion: input.targetProjectVersion ?? null,
    projectRequestId: input.projectRequestId ?? null,
    questRequestIds: input.questRequestIds,
  };
}

function sourceMatches(
  entity: { sourceTemplate: TemplateProvenance | null },
  expected: TemplateProvenance,
) {
  return (
    entity.sourceTemplate?.id === expected.id &&
    entity.sourceTemplate.kind === expected.kind &&
    entity.sourceTemplate.version === expected.version
  );
}

export async function applyTemplate(input: ApplyTemplateInput) {
  const ownerKey = owner(input.ownerKey);
  const requestId = id(input.requestId, "request ID");
  const templateId = id(input.templateId, "template ID");
  if (!Number.isSafeInteger(input.templateVersion) || input.templateVersion < 1)
    throw new WorkspaceError("Invalid template version.", 400);
  if (
    input.targetProjectVersion != null &&
    (!Number.isSafeInteger(input.targetProjectVersion) ||
      input.targetProjectVersion < 1)
  )
    throw new WorkspaceError("Invalid target project version.", 400);
  requireApplyTargetVersion(input);
  if (!Array.isArray(input.questRequestIds))
    throw new WorkspaceError("Provide quest request IDs.", 400);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const receiptRows = await tx`
      SELECT * FROM template_apply_receipts
      WHERE owner_key=${ownerKey} AND request_id=${requestId}
      FOR UPDATE
    `;
    if (receiptRows[0]) {
      const receipt = receiptRows[0];
      const recorded = receipt.normalized_payload as Record<string, unknown>;
      const recordedIdentity = {
        mode: recorded.mode,
        templateId: recorded.templateId,
        templateVersion: recorded.templateVersion,
        targetProjectId: recorded.targetProjectId ?? null,
        targetProjectVersion: recorded.targetProjectVersion ?? null,
        projectRequestId: recorded.projectRequestId ?? null,
        questRequestIds: recorded.questRequestIds,
      };
      if (
        String(receipt.mode) !== input.mode ||
        String(
          input.mode === "project"
            ? receipt.project_template_id
            : receipt.quest_template_id,
        ) !== templateId ||
        Number(receipt.template_version) !== input.templateVersion ||
        stable(recordedIdentity) !== stable(applyIdentity(input))
      )
        throw new WorkspaceError(
          "This apply request was reused with different inputs.",
          409,
        );
      return {
        replayed: true,
        receiptId: requestId,
        projectId: receipt.project_id ? String(receipt.project_id) : null,
        questIds: (receipt.quest_ids ?? []).map(String),
      };
    }
    const template =
      input.mode === "project"
        ? await readProjectTemplate(
            tx,
            ownerKey,
            templateId,
            input.templateVersion,
            true,
          )
        : await readQuestTemplate(
            tx,
            ownerKey,
            templateId,
            input.templateVersion,
            true,
          );
    const expectedChildren =
      input.mode === "project"
        ? (template as ProjectTemplate).quests
        : [template as QuestTemplate];
    if (input.questRequestIds.length !== expectedChildren.length)
      throw new WorkspaceError(
        "Template child order changed. Review the preview.",
        409,
      );
    for (const request of input.questRequestIds)
      id(request, "quest request ID");
    if (input.mode === "project") {
      if (!input.projectRequestId)
        throw new WorkspaceError("Provide a project request ID.", 400);
      id(input.projectRequestId, "project request ID");
      if (input.targetProjectId)
        throw new WorkspaceError(
          "Project templates cannot target a project.",
          400,
        );
    }
    const normalized = normalizedApply(input, template);
    const hash = payloadHash(normalized);
    let targetProject = null;
    if (input.targetProjectId) {
      const targetId = id(input.targetProjectId, "target project ID");
      const rows = await tx`
        SELECT * FROM projects
        WHERE owner_key=${ownerKey} AND id=${targetId}
        FOR UPDATE
      `;
      if (!rows[0]) throw new WorkspaceError("Target project not found.", 404);
      if (["archived", "done"].includes(String(rows[0].state)))
        throw new WorkspaceError("Template target project is closed.", 409);
      const currentVersion = Number(rows[0].version);
      requireTargetProjectVersion(currentVersion, input.targetProjectVersion);
      targetProject = { id: targetId, version: currentVersion };
    }
    const projectProvenance =
      input.mode === "project"
        ? provenance(template.id, "project", template.version)
        : null;
    const projectResult =
      input.mode === "project"
        ? await insertProjectTx(
            tx,
            {
              requestId: input.projectRequestId!,
              name: (template as ProjectTemplate).name,
              description: (template as ProjectTemplate).description,
            },
            ownerKey,
            projectProvenance,
          )
        : null;
    if (
      projectResult &&
      !projectResult.created &&
      !sourceMatches(projectResult.entity, projectProvenance!)
    )
      throw new WorkspaceError(
        "The project request ID is already in use.",
        409,
      );
    const projectId = projectResult?.entity.id ?? targetProject?.id ?? null;
    const quests = [];
    for (const [index, child] of expectedChildren.entries()) {
      const childProvenance = provenance(child.id, "quest", child.version);
      const result = await insertQuestTx(
        tx,
        {
          requestId: input.questRequestIds[index],
          projectId,
          title: child.title,
          notes: child.notes,
          estimateMinutes: child.estimateMinutes,
          blockedReason: child.blockedReason,
        },
        ownerKey,
        childProvenance,
      );
      if (
        !result.created &&
        (!sourceMatches(result.entity, childProvenance) ||
          result.entity.projectId !== projectId)
      )
        throw new WorkspaceError("A quest request ID is already in use.", 409);
      quests.push(result.entity);
    }
    const receipt = await tx`
      INSERT INTO template_apply_receipts
        (owner_key, request_id, mode, project_template_id, quest_template_id, template_version,
         payload_hash, normalized_payload, target_project_id, target_project_version, project_id, quest_ids, created_at)
      VALUES
        (${ownerKey}, ${requestId}, ${input.mode},
         ${input.mode === "project" ? template.id : null},
         ${input.mode === "quest" ? template.id : null},
         ${template.version}, ${hash}, ${JSON.stringify(normalized)}::jsonb,
         ${targetProject?.id ?? null}, ${input.targetProjectVersion ?? null},
         ${projectId}, ${quests.map((quest) => quest.id)}, ${new Date().toISOString()})
      ON CONFLICT (owner_key, request_id) DO NOTHING
      RETURNING request_id
    `;
    if (!receipt[0]) {
      const replay = await tx`
        SELECT payload_hash, project_id, quest_ids FROM template_apply_receipts
        WHERE owner_key=${ownerKey} AND request_id=${requestId}
      `;
      if (!replay[0] || String(replay[0].payload_hash) !== hash)
        throw new WorkspaceError(
          "This apply request was reused with different inputs.",
          409,
        );
      return {
        replayed: true,
        receiptId: requestId,
        projectId: replay[0].project_id ? String(replay[0].project_id) : null,
        questIds: (replay[0].quest_ids ?? []).map(String),
      };
    }
    return {
      replayed: false,
      receiptId: requestId,
      projectId,
      questIds: quests.map((quest) => quest.id),
      payloadHash: hash,
    };
  });
}
