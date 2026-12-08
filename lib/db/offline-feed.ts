import type postgres from "postgres";
import {
  DEFAULT_WORKFLOW_PROMPTS,
  WORKFLOW_PROMPT_KEYS,
  isWorkflowPromptKey,
} from "../prompt-template";

/** The only record kinds that may cross the offline read boundary. */
export const OFFLINE_KINDS = [
  "library",
  "project_area",
  "project",
  "quest_group",
  "quest",
  "milestone",
  "weekly_week",
  "weekly_membership",
  "prompt",
  "prompt_history",
  "crew",
  "run",
  "run_event",
  "run_artifact",
  "attachment_manifest",
  "review_collection",
  "review_collection_member",
  "note_relation",
  "person",
  "person_interaction",
  "follow_up",
  "project_template",
  "quest_template",
  "recurrence",
  "recurrence_occurrence",
  "product_workflow",
  "activity_event",
  "person_relationship",
  "movement_review_source",
  "movement_review_item",
  "movement_review_conversion",
  "habit",
  "habit_check_in",
  "recurring_task",
  "recurring_task_occurrence",
] as const;

export type OfflineKind = (typeof OFFLINE_KINDS)[number];
export type OfflineData = Record<string, unknown>;
export type OfflineRecord = {
  kind: OfflineKind;
  id: string;
  version: number;
  data: OfflineData | null;
};

export type SqlExecutor = postgres.Sql;

function iso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function requiredIso(value: unknown): string {
  return iso(value) ?? "";
}

function numberValue(value: unknown): number | null {
  return value == null ? null : Number(value);
}

function boolValue(value: unknown): boolean {
  return Boolean(value);
}

function visibleRunContext(value: unknown): OfflineData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const scope = value as Record<string, unknown>;
  const text = (key: string) =>
    typeof scope[key] === "string" ? scope[key] : null;
  const sourceList = (key: string) =>
    Array.isArray(scope[key])
      ? scope[key]
          .filter(
            (item): item is Record<string, unknown> =>
              Boolean(item) && typeof item === "object" && !Array.isArray(item),
          )
          .map((item) => ({
            id: typeof item.id === "string" ? item.id : null,
            version: Number.isInteger(item.version)
              ? Number(item.version)
              : null,
            kind: typeof item.kind === "string" ? item.kind : undefined,
            title: typeof item.title === "string" ? item.title : "",
            body: typeof item.body === "string" ? item.body : "",
          }))
      : [];
  return {
    goal: text("goal"),
    questTitle: text("questTitle"),
    questNotes: text("questNotes"),
    items: sourceList("items"),
    guideSources: sourceList("guideSources"),
  };
}

function safeActivityMetadata(value: unknown): OfflineData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const hidden =
    /secret|token|credential|password|authorization|scope|payload/i;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      ([key, entry]) =>
        !hidden.test(key) &&
        (entry === null ||
          typeof entry === "string" ||
          typeof entry === "number" ||
          typeof entry === "boolean"),
    ),
  );
}

function asKind(value: string): OfflineKind {
  if ((OFFLINE_KINDS as readonly string[]).includes(value))
    return value as OfflineKind;
  throw new Error(`Unsupported offline kind: ${value}`);
}

function project(
  kind: OfflineKind,
  id: string,
  row: Record<string, unknown>,
): OfflineRecord {
  const data: OfflineData = (() => {
    switch (kind) {
      case "library":
        return {
          id: String(row.id),
          kind: String(row.kind),
          title: String(row.title),
          body: String(row.body ?? ""),
          originalUrl:
            row.original_url == null ? null : String(row.original_url),
          tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
          status: String(row.status),
          capturedAt: requiredIso(row.captured_at),
          archivedAt: iso(row.archived_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "project_area":
        return {
          id: String(row.id),
          name: String(row.name),
          description: String(row.description ?? ""),
          archivedAt: iso(row.archived_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "project":
        return {
          id: String(row.id),
          name: String(row.name),
          description: String(row.description ?? ""),
          state: String(row.state),
          archivedFromState:
            row.archived_from_state == null
              ? null
              : String(row.archived_from_state),
          lastDecision: String(row.last_decision ?? ""),
          nextAction: String(row.next_action ?? ""),
          checkpointAt: iso(row.checkpoint_at),
          priority: Number(row.priority ?? 0),
          targetStartDate:
            row.target_start_date == null
              ? null
              : String(row.target_start_date),
          targetEndDate:
            row.target_end_date == null ? null : String(row.target_end_date),
          parentProjectId:
            row.parent_project_id == null
              ? null
              : String(row.parent_project_id),
          areaId: row.area_id == null ? null : String(row.area_id),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "quest_group":
        return {
          id: String(row.id),
          projectId: row.project_id == null ? null : String(row.project_id),
          title: String(row.title),
          notes: String(row.notes ?? ""),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "quest":
        return {
          id: String(row.id),
          projectId: row.project_id == null ? null : String(row.project_id),
          parentQuestId:
            row.parent_quest_id == null ? null : String(row.parent_quest_id),
          questGroupId:
            row.quest_group_id == null ? null : String(row.quest_group_id),
          milestoneId:
            row.milestone_id == null ? null : String(row.milestone_id),
          sourceItemId:
            row.source_item_id == null ? null : String(row.source_item_id),
          title: String(row.title),
          notes: String(row.notes ?? ""),
          estimateMinutes: numberValue(row.estimate_minutes),
          status: String(row.status),
          blockedReason:
            row.blocked_reason == null ? null : String(row.blocked_reason),
          archivedAt: iso(row.archived_at),
          priority: Number(row.priority ?? 0),
          targetStartDate:
            row.target_start_date == null
              ? null
              : String(row.target_start_date),
          targetEndDate:
            row.target_end_date == null ? null : String(row.target_end_date),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "milestone":
        return {
          id: String(row.id),
          projectId: String(row.project_id),
          title: String(row.title),
          position: Number(row.position),
          completedAt: iso(row.completed_at),
        };
      case "weekly_week":
        return {
          weekStart: String(row.week_start),
          items: Array.isArray(row.items) ? row.items : [],
        };
      case "weekly_membership":
        return {
          weekStart: String(row.week_start),
          position: Number(row.position),
          questId: row.quest_id == null ? null : String(row.quest_id),
          questGroupId:
            row.quest_group_id == null ? null : String(row.quest_group_id),
        };
      case "prompt":
        return {
          id,
          key: String(row.prompt_key),
          body: String(row.body ?? ""),
          companionId:
            row.companion_id == null ? null : String(row.companion_id),
          updatedAt: requiredIso(row.updated_at),
        };
      case "prompt_history":
        return {
          id: String(row.id),
          key: String(row.prompt_key),
          companionId:
            row.companion_id == null ? null : String(row.companion_id),
          promptVersion: Number(row.version),
          body: String(row.body),
          action: String(row.action),
          createdAt: requiredIso(row.created_at),
        };
      case "crew":
        return {
          id: String(row.id),
          templateId: String(row.template_id),
          name: String(row.name),
          role: String(row.role),
          purpose: String(row.purpose),
          specialties: Array.isArray(row.specialties)
            ? row.specialties.map(String)
            : [],
          defaultHarnessId: String(row.default_harness_id),
          enabled: boolValue(row.enabled),
          canWriteDraft: boolValue(row.can_write_draft),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "run":
        return {
          id: String(row.id),
          questId: row.quest_id == null ? null : String(row.quest_id),
          contentItemId:
            row.content_item_id == null ? null : String(row.content_item_id),
          runKind: String(row.run_kind),
          scenario: String(row.scenario),
          status: String(row.status),
          reviewState:
            row.review_state == null ? null : String(row.review_state),
          adapterId: String(row.adapter_id),
          model: row.model == null ? null : String(row.model),
          harnessVersion:
            row.harness_version == null ? null : String(row.harness_version),
          startedAt: iso(row.started_at),
          finishedAt: iso(row.finished_at),
          context: visibleRunContext(row.scope),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "run_event":
        return {
          runId: String(row.run_id),
          sequence: Number(row.sequence),
          type: String(row.type),
          createdAt: requiredIso(row.created_at),
        };
      case "run_artifact":
        return {
          runId: String(row.run_id),
          body: String(row.body),
          checksum: String(row.checksum),
          createdAt: requiredIso(row.created_at),
          available: true,
        };
      case "attachment_manifest":
        return {
          id: String(row.id),
          contentItemId: String(row.content_item_id),
          sourceMediaType:
            row.source_media_type == null
              ? null
              : String(row.source_media_type),
          detectedMediaType: String(row.detected_media_type),
          checksumSha256: String(row.checksum_sha256),
          byteSize: Number(row.byte_size),
          position: Number(row.position),
          caption: row.caption == null ? null : String(row.caption),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "review_collection":
        return {
          id: String(row.id),
          name: String(row.name),
          status: String(row.status),
          version: Number(row.version),
          members: Array.isArray(row.members) ? row.members : [],
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "review_collection_member":
        return {
          id: String(row.id),
          collectionId: String(row.collection_id),
          itemId: String(row.item_id),
          position: Number(row.position),
          itemVersion: Number(row.item_version),
          itemStatus: String(row.item_status),
          memberStatus: String(row.member_status),
          origin: String(row.origin),
          decision: String(row.decision),
          decisionAt: iso(row.decision_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "note_relation":
        return {
          id: String(row.id),
          sourceItemId: String(row.source_item_id),
          sourceVersion: Number(row.source_version),
          occurrenceLocator: String(row.occurrence_locator),
          relationType: String(row.relation_type),
          targetItemId:
            row.target_item_id == null ? null : String(row.target_item_id),
          targetStatus: String(row.target_status),
          anchorStatus: String(row.anchor_status),
          relationStatus: String(row.relation_status),
          retiredAt: iso(row.retired_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "person":
        return {
          id: String(row.id),
          displayName: String(row.display_name),
          organization:
            row.organization == null ? null : String(row.organization),
          notes: String(row.notes ?? ""),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "person_interaction":
        return {
          id: String(row.id),
          personId: String(row.person_id),
          occurredAt: requiredIso(row.occurred_at),
          summary: String(row.summary),
          channel: String(row.channel),
          followUpOn:
            row.follow_up_on == null ? null : String(row.follow_up_on),
          followUpStatus: String(row.follow_up_status),
          followUpSnoozedUntil:
            row.follow_up_snoozed_until == null
              ? null
              : String(row.follow_up_snoozed_until),
          followUpCompletedAt: iso(row.follow_up_completed_at),
          sourceItemId:
            row.source_item_id == null ? null : String(row.source_item_id),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "follow_up":
        return {
          id: String(row.id),
          personId: String(row.person_id),
          interactionId: String(row.interaction_id),
          action: String(row.action),
          resultingVersion: Number(row.resulting_version),
          fromStatus: String(row.from_status),
          toStatus: String(row.to_status),
          toFollowUpOn:
            row.to_follow_up_on == null ? null : String(row.to_follow_up_on),
          snoozedUntil:
            row.snoozed_until == null ? null : String(row.snoozed_until),
          calendarOn: String(row.calendar_on),
          recordedAt: requiredIso(row.recorded_at),
        };
      case "project_template":
        return {
          id: String(row.id),
          name: String(row.name),
          description: String(row.description ?? ""),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "quest_template":
        return {
          id: String(row.id),
          projectTemplateId:
            row.project_template_id == null
              ? null
              : String(row.project_template_id),
          title: String(row.title),
          notes: String(row.notes ?? ""),
          estimateMinutes: numberValue(row.estimate_minutes),
          blockedReason:
            row.blocked_reason == null ? null : String(row.blocked_reason),
          position: Number(row.position),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "recurrence":
        return {
          id: String(row.id),
          mode: String(row.mode),
          templateId: String(row.template_id),
          templateKind: String(row.template_kind),
          templateVersion: Number(row.template_version),
          targetProjectId:
            row.target_project_id == null
              ? null
              : String(row.target_project_id),
          timezone: String(row.timezone),
          startDate: String(row.start_date),
          endDate: row.end_date == null ? null : String(row.end_date),
          frequency: String(row.frequency),
          interval: Number(row.interval),
          weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(String) : [],
          monthDay: row.month_day == null ? null : String(row.month_day),
          dueOffsetDays: Number(row.due_offset_days),
          state: String(row.state),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "recurrence_occurrence":
        return {
          id: String(row.id),
          recurrenceId: String(row.recurrence_id),
          occurrenceKey: String(row.occurrence_key),
          originalScheduledOn: String(row.original_scheduled_on),
          effectiveScheduledOn: String(row.effective_scheduled_on),
          effectiveDueOn: String(row.effective_due_on),
          state: String(row.state),
          instanceProjectId:
            row.instance_project_id == null
              ? null
              : String(row.instance_project_id),
          instanceQuestId:
            row.instance_quest_id == null
              ? null
              : String(row.instance_quest_id),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "product_workflow":
        return {
          id: String(row.id),
          workflowKind: String(row.workflow_kind),
          requestId: String(row.request_id),
          status: String(row.status),
          payload:
            row.payload && typeof row.payload === "object" ? row.payload : {},
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "activity_event":
        return {
          id: String(row.id),
          eventKind: String(row.event_kind),
          subjectType: String(row.subject_type),
          subjectId: row.subject_id == null ? null : String(row.subject_id),
          summary: String(row.summary),
          metadata: safeActivityMetadata(row.metadata),
          occurredAt: requiredIso(row.occurred_at),
        };
      case "person_relationship":
        return {
          id: String(row.id),
          personId: String(row.person_id),
          libraryItemId:
            row.library_item_id == null ? null : String(row.library_item_id),
          projectId: row.project_id == null ? null : String(row.project_id),
          questId: row.quest_id == null ? null : String(row.quest_id),
          removedAt: iso(row.removed_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "movement_review_source":
        return {
          id: String(row.id),
          sourceId: String(row.source_id),
          sourceChecksum: String(row.source_checksum),
          sourceVersion: Number(row.source_version),
          sourceName: String(row.source_name),
          formatVersion: String(row.format_version),
          createdAt: requiredIso(row.created_at),
        };
      case "movement_review_item":
        return {
          id: String(row.id),
          contentItemId: String(row.content_item_id),
          canonicalSourceItemId:
            row.canonical_source_item_id == null
              ? null
              : String(row.canonical_source_item_id),
          sourceId: String(row.source_id),
          sourceChecksum: String(row.source_checksum),
          sourceVersion: Number(row.source_version),
          occurrenceKey: String(row.occurrence_key),
          position: Number(row.position),
          rawText: String(row.raw_text),
          checked: boolValue(row.checked),
          unresolvedReference: boolValue(row.unresolved_reference),
          state: String(row.state),
          archivedFromState:
            row.archived_from_state == null
              ? null
              : String(row.archived_from_state),
          archivedAt: iso(row.archived_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "movement_review_conversion":
        return {
          id: String(row.id),
          reviewItemId: String(row.review_item_id),
          targetKind: String(row.target_kind),
          targetId: String(row.target_id),
          sourceContentItemId: String(row.source_content_item_id),
          createdAt: requiredIso(row.created_at),
        };
      case "habit":
        return {
          id: String(row.id),
          title: String(row.title),
          weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(String) : [],
          state: String(row.state),
          archivedAt: iso(row.archived_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "habit_check_in":
        return {
          id: String(row.id),
          habitId: String(row.habit_id),
          checkInDate: String(row.check_in_date),
          completed: boolValue(row.completed),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "recurring_task":
        return {
          id: String(row.id),
          title: String(row.title),
          projectId: row.project_id == null ? null : String(row.project_id),
          questGroupId: row.quest_group_id == null ? null : String(row.quest_group_id),
          timezone: String(row.timezone),
          startDate: String(row.start_date),
          endDate: row.end_date == null ? null : String(row.end_date),
          frequency: String(row.frequency),
          scheduleInterval: Number(row.schedule_interval),
          weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(String) : [],
          monthDay: row.month_day == null ? null : String(row.month_day),
          dueOffsetDays: Number(row.due_offset_days),
          state: String(row.state),
          archivedFromState: row.archived_from_state == null ? null : String(row.archived_from_state),
          archivedAt: iso(row.archived_at),
          lastSatisfiedOn: row.last_satisfied_on == null ? null : String(row.last_satisfied_on),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
      case "recurring_task_occurrence":
        return {
          id: String(row.id),
          recurringTaskId: String(row.recurring_task_id),
          occurrenceKey: String(row.occurrence_key),
          scheduledOn: String(row.scheduled_on),
          dueOn: String(row.due_on),
          state: String(row.state),
          completedAt: iso(row.completed_at),
          createdAt: requiredIso(row.created_at),
          updatedAt: requiredIso(row.updated_at),
        };
    }
  })();
  return { kind, id, version: Number(row.version ?? 1), data };
}

function rowQuery(sql: SqlExecutor, kind: OfflineKind, id: string) {
  switch (kind) {
    case "library":
      return sql`SELECT id,kind,title,body,original_url,tags,status,captured_at,archived_at,created_at,updated_at,version FROM content_items WHERE owner_key='local' AND id=${id}`;
    case "project_area":
      return sql`SELECT id,name,description,archived_at,created_at,updated_at,version FROM project_areas WHERE owner_key='local' AND id=${id}`;
    case "project":
      return sql`SELECT id,name,description,state,archived_from_state,last_decision,next_action,checkpoint_at,priority,target_start_date,target_end_date,parent_project_id,area_id,created_at,updated_at,version FROM projects WHERE owner_key='local' AND id=${id}`;
    case "quest_group":
      return sql`SELECT id,project_id,title,notes,created_at,updated_at,version FROM quest_groups WHERE owner_key='local' AND id=${id}`;
    case "quest":
      return sql`SELECT id,project_id,parent_quest_id,quest_group_id,milestone_id,source_item_id,title,notes,estimate_minutes,status,blocked_reason,archived_at,priority,target_start_date,target_end_date,created_at,updated_at,version FROM quests WHERE owner_key='local' AND id=${id}`;
    case "milestone":
      return sql`SELECT id,project_id,title,position,completed_at,version FROM project_milestones WHERE owner_key='local' AND id=${id}`;
    case "weekly_week":
      return sql`SELECT w.week_start,w.version,coalesce(json_agg(json_build_object('kind', CASE WHEN m.review_item_id IS NOT NULL THEN 'review' WHEN m.quest_group_id IS NOT NULL THEN 'quest' ELSE 'task' END, 'id',coalesce(m.review_item_id,m.quest_group_id,m.quest_id)) ORDER BY m.position) FILTER (WHERE m.position IS NOT NULL),'[]'::json) AS items FROM weekly_weeks w LEFT JOIN weekly_quest_memberships m ON m.owner_key=w.owner_key AND m.week_start=w.week_start WHERE w.owner_key='local' AND w.week_start=${id} GROUP BY w.week_start,w.version`;
    case "weekly_membership": {
      const [weekStart, position, questId = "", questGroupId = ""] =
        id.split(":");
      return sql`SELECT week_start,position,quest_id,quest_group_id,1 AS version FROM weekly_quest_memberships WHERE owner_key='local' AND week_start=${weekStart} AND position=${Number(position)} AND coalesce(quest_id::text,'')=${questId} AND coalesce(quest_group_id::text,'')=${questGroupId}`;
    }
    case "prompt": {
      if (
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          id,
        )
      )
        return sql`SELECT id,prompt_key,companion_id,body,updated_at,version FROM agent_prompts WHERE owner_key='local' AND id=${id}`;
      const separator = id.lastIndexOf(":");
      const companionId = separator >= 0 ? id.slice(separator + 1) : null;
      const promptKey = separator >= 0 ? id.slice(0, separator) : id;
      return companionId
        ? sql`SELECT id,prompt_key,companion_id,body,updated_at,version FROM agent_prompts WHERE owner_key='local' AND prompt_key=${promptKey} AND companion_id=${companionId}`
        : sql`SELECT id,prompt_key,companion_id,body,updated_at,version FROM agent_prompts WHERE owner_key='local' AND prompt_key=${promptKey} AND companion_id IS NULL`;
    }
    case "prompt_history":
      return sql`SELECT id,prompt_key,companion_id,version,body,action,created_at FROM agent_prompt_history WHERE owner_key='local' AND id=${id}`;
    case "crew":
      return sql`SELECT id,template_id,name,role,purpose,specialties,default_harness_id,enabled,created_at,updated_at,version, EXISTS(SELECT 1 FROM agent_grants g WHERE g.agent_id=agents.id AND g.capability_id='write_draft' AND g.enabled) AS can_write_draft FROM agents WHERE owner_key='local' AND id=${id}`;
    case "run":
      return sql`SELECT id,quest_id,content_item_id,run_kind,scenario,status,review_state,adapter_id,model,harness_version,scope,started_at,finished_at,created_at,updated_at,version FROM agent_runs WHERE owner_key='local' AND id=${id}`;
    case "run_event":
      return sql`SELECT e.id,e.run_id,e.sequence,e.type,e.created_at,1 AS version FROM run_events e JOIN agent_runs r ON r.id=e.run_id AND r.owner_key='local' WHERE e.id=${id}`;
    case "run_artifact":
      return sql`SELECT a.id,a.run_id,a.body,a.checksum,a.created_at,1 AS version FROM run_artifacts a JOIN agent_runs r ON r.id=a.run_id AND r.owner_key='local' WHERE a.id=${id}`;
    case "attachment_manifest":
      return sql`SELECT id,content_item_id,source_media_type,detected_media_type,checksum_sha256,byte_size,position,caption,created_at,updated_at,version FROM content_item_attachments WHERE owner_key='local' AND id=${id}`;
    case "review_collection":
      return sql`SELECT c.id,c.name,c.status,c.version,c.created_at,c.updated_at,coalesce(json_agg(json_build_object('id',m.id,'itemId',m.item_id,'position',m.position,'itemVersion',m.item_version,'memberStatus',m.member_status,'decision',m.decision) ORDER BY m.position) FILTER (WHERE m.id IS NOT NULL),'[]'::json) AS members FROM review_collections c LEFT JOIN review_collection_members m ON m.owner_key=c.owner_key AND m.collection_id=c.id WHERE c.owner_key='local' AND c.id=${id} GROUP BY c.id,c.name,c.status,c.version,c.created_at,c.updated_at`;
    case "review_collection_member":
      return sql`SELECT id,collection_id,item_id,position,item_version,item_status,member_status,origin,decision,decision_at,version,created_at,updated_at FROM review_collection_members WHERE owner_key='local' AND id=${id}`;
    case "note_relation":
      return sql`SELECT id,source_item_id,source_version,occurrence_locator,relation_type,target_item_id,target_status,anchor_status,relation_status,retired_at,created_at,updated_at,version FROM note_relations WHERE owner_key='local' AND id=${id}`;
    case "person":
      return sql`SELECT id,display_name,organization,notes,created_at,updated_at,version FROM people WHERE owner_key='local' AND id=${id}`;
    case "person_interaction":
      return sql`SELECT id,person_id,occurred_at,summary,channel,follow_up_on,follow_up_status,follow_up_snoozed_until,follow_up_completed_at,source_item_id,created_at,updated_at,version FROM person_interactions WHERE owner_key='local' AND id=${id}`;
    case "follow_up":
      return sql`SELECT id,person_id,interaction_id,action,resulting_version,from_status,to_status,to_follow_up_on,snoozed_until,calendar_on,recorded_at,1 AS version FROM person_follow_up_actions WHERE owner_key='local' AND id=${id}`;
    case "project_template":
      return sql`SELECT id,name,description,created_at,updated_at,version FROM project_templates WHERE owner_key='local' AND id=${id}`;
    case "quest_template":
      return sql`SELECT id,project_template_id,title,notes,estimate_minutes,blocked_reason,position,created_at,updated_at,version FROM quest_templates WHERE owner_key='local' AND id=${id}`;
    case "recurrence":
      return sql`SELECT id,mode,template_id,template_kind,template_version,target_project_id,timezone,start_date,end_date,frequency,interval,weekdays,month_day,due_offset_days,state,created_at,updated_at,version FROM recurrences WHERE owner_key='local' AND id=${id}`;
    case "recurrence_occurrence":
      return sql`SELECT id,recurrence_id,occurrence_key,original_scheduled_on,effective_scheduled_on,effective_due_on,state,instance_project_id,instance_quest_id,created_at,updated_at,version FROM recurrence_occurrences WHERE owner_key='local' AND id=${id}`;
    case "product_workflow":
      return sql`SELECT id,workflow_kind,request_id,status,payload,created_at,updated_at,version FROM product_workflows WHERE owner_key='local' AND id=${id}`;
    case "activity_event":
      return sql`SELECT id,event_kind,subject_type,subject_id,summary,metadata,occurred_at,1 AS version FROM product_activity_events WHERE owner_key='local' AND id=${id}`;
    case "person_relationship":
      return sql`SELECT id,person_id,library_item_id,project_id,quest_id,removed_at,created_at,updated_at,version FROM person_relationships WHERE owner_key='local' AND id=${id}`;
    case "movement_review_source":
      return sql`SELECT id,source_id,source_checksum,source_version,source_name,format_version,created_at,1 AS version FROM movement_review_sources WHERE owner_key='local' AND id=${id}`;
    case "movement_review_item":
      return sql`SELECT id,content_item_id,canonical_source_item_id,source_id,source_checksum,source_version,occurrence_key,position,raw_text,checked,unresolved_reference,state,archived_from_state,archived_at,created_at,updated_at,version FROM movement_review_items WHERE owner_key='local' AND id=${id}`;
    case "movement_review_conversion":
      return sql`SELECT id,review_item_id,target_kind,target_id,source_content_item_id,created_at,1 AS version FROM movement_review_conversions WHERE owner_key='local' AND id=${id}`;
    case "habit":
      return sql`SELECT id,title,weekdays,state,archived_at,created_at,updated_at,version FROM habits WHERE owner_key='local' AND id=${id}`;
    case "habit_check_in":
      return sql`SELECT id,habit_id,check_in_date,completed,created_at,updated_at,version FROM habit_check_ins WHERE owner_key='local' AND id=${id}`;
    case "recurring_task":
      return sql`SELECT id,title,project_id,quest_group_id,timezone,start_date,end_date,frequency,schedule_interval,weekdays,month_day,due_offset_days,state,archived_from_state,archived_at,last_satisfied_on,created_at,updated_at,version FROM recurring_tasks WHERE owner_key='local' AND id=${id}`;
    case "recurring_task_occurrence":
      return sql`SELECT id,recurring_task_id,occurrence_key,scheduled_on,due_on,state,completed_at,created_at,updated_at,version FROM recurring_task_occurrences WHERE owner_key='local' AND id=${id}`;
  }
}

function defaultPrompt(id: string): OfflineRecord | null {
  if (!isWorkflowPromptKey(id)) return null;
  return {
    kind: "prompt",
    id,
    version: 1,
    data: {
      id,
      key: id,
      companionId: null,
      body: DEFAULT_WORKFLOW_PROMPTS[id],
      updatedAt: null,
    },
  };
}

/** Read one owner-scoped, allowlisted record. Safe inside an existing tx. */
export async function getOfflineRecord(
  sql: SqlExecutor,
  kindInput: string,
  id: string,
): Promise<OfflineRecord | null> {
  const kind = asKind(kindInput);
  const rows = await rowQuery(sql, kind, id);
  return rows[0]
    ? project(kind, id, rows[0])
    : kind === "prompt"
      ? defaultPrompt(id)
      : null;
}

function allRowsQuery(sql: SqlExecutor, kind: OfflineKind) {
  switch (kind) {
    case "library":
      return sql`SELECT id,kind,title,body,original_url,tags,status,captured_at,archived_at,created_at,updated_at,version FROM content_items WHERE owner_key='local'`;
    case "project_area":
      return sql`SELECT id,name,description,archived_at,created_at,updated_at,version FROM project_areas WHERE owner_key='local'`;
    case "project":
      return sql`SELECT id,name,description,state,archived_from_state,last_decision,next_action,checkpoint_at,priority,target_start_date,target_end_date,parent_project_id,area_id,created_at,updated_at,version FROM projects WHERE owner_key='local'`;
    case "quest_group":
      return sql`SELECT id,project_id,title,notes,created_at,updated_at,version FROM quest_groups WHERE owner_key='local'`;
    case "quest":
      return sql`SELECT id,project_id,parent_quest_id,quest_group_id,milestone_id,source_item_id,title,notes,estimate_minutes,status,blocked_reason,archived_at,priority,target_start_date,target_end_date,created_at,updated_at,version FROM quests WHERE owner_key='local'`;
    case "milestone":
      return sql`SELECT id,project_id,title,position,completed_at,version FROM project_milestones WHERE owner_key='local'`;
    case "weekly_week":
      return sql`SELECT w.week_start AS id,w.week_start,w.version,coalesce(json_agg(json_build_object('kind', CASE WHEN m.review_item_id IS NOT NULL THEN 'review' WHEN m.quest_group_id IS NOT NULL THEN 'quest' ELSE 'task' END, 'id',coalesce(m.review_item_id,m.quest_group_id,m.quest_id)) ORDER BY m.position) FILTER (WHERE m.position IS NOT NULL),'[]'::json) AS items FROM weekly_weeks w LEFT JOIN weekly_quest_memberships m ON m.owner_key=w.owner_key AND m.week_start=w.week_start WHERE w.owner_key='local' GROUP BY w.week_start,w.version`;
    case "weekly_membership":
      return sql`SELECT concat_ws(':',week_start,position,coalesce(quest_id::text,''),coalesce(quest_group_id::text,'')) AS id,week_start,position,quest_id,quest_group_id,1 AS version FROM weekly_quest_memberships WHERE owner_key='local'`;
    case "prompt":
      return sql`SELECT prompt_key || CASE WHEN companion_id IS NULL THEN '' ELSE ':' || companion_id::text END AS id,agent_prompts.id AS row_id,prompt_key,companion_id,body,updated_at,version FROM agent_prompts WHERE owner_key='local'`;
    case "prompt_history":
      return sql`SELECT id,prompt_key,companion_id,version,body,action,created_at FROM agent_prompt_history WHERE owner_key='local'`;
    case "crew":
      return sql`SELECT id,template_id,name,role,purpose,specialties,default_harness_id,enabled,created_at,updated_at,version, EXISTS(SELECT 1 FROM agent_grants g WHERE g.agent_id=agents.id AND g.capability_id='write_draft' AND g.enabled) AS can_write_draft FROM agents WHERE owner_key='local'`;
    case "run":
      return sql`SELECT id,quest_id,content_item_id,run_kind,scenario,status,review_state,adapter_id,model,harness_version,scope,started_at,finished_at,created_at,updated_at,version FROM agent_runs WHERE owner_key='local'`;
    case "run_event":
      return sql`SELECT e.id,e.run_id,e.sequence,e.type,e.created_at,1 AS version FROM run_events e JOIN agent_runs r ON r.id=e.run_id AND r.owner_key='local'`;
    case "run_artifact":
      return sql`SELECT a.id,a.run_id,a.body,a.checksum,a.created_at,1 AS version FROM run_artifacts a JOIN agent_runs r ON r.id=a.run_id AND r.owner_key='local'`;
    case "attachment_manifest":
      return sql`SELECT id,content_item_id,source_media_type,detected_media_type,checksum_sha256,byte_size,position,caption,created_at,updated_at,version FROM content_item_attachments WHERE owner_key='local'`;
    case "review_collection":
      return sql`SELECT c.id,c.name,c.status,c.version,c.created_at,c.updated_at,coalesce(json_agg(json_build_object('id',m.id,'itemId',m.item_id,'position',m.position,'itemVersion',m.item_version,'memberStatus',m.member_status,'decision',m.decision) ORDER BY m.position) FILTER (WHERE m.id IS NOT NULL),'[]'::json) AS members FROM review_collections c LEFT JOIN review_collection_members m ON m.owner_key=c.owner_key AND m.collection_id=c.id WHERE c.owner_key='local' GROUP BY c.id,c.name,c.status,c.version,c.created_at,c.updated_at`;
    case "review_collection_member":
      return sql`SELECT id,collection_id,item_id,position,item_version,item_status,member_status,origin,decision,decision_at,version,created_at,updated_at FROM review_collection_members WHERE owner_key='local'`;
    case "note_relation":
      return sql`SELECT id,source_item_id,source_version,occurrence_locator,relation_type,target_item_id,target_status,anchor_status,relation_status,retired_at,created_at,updated_at,version FROM note_relations WHERE owner_key='local'`;
    case "person":
      return sql`SELECT id,display_name,organization,notes,created_at,updated_at,version FROM people WHERE owner_key='local'`;
    case "person_interaction":
      return sql`SELECT id,person_id,occurred_at,summary,channel,follow_up_on,follow_up_status,follow_up_snoozed_until,follow_up_completed_at,source_item_id,created_at,updated_at,version FROM person_interactions WHERE owner_key='local'`;
    case "follow_up":
      return sql`SELECT id,person_id,interaction_id,action,resulting_version,from_status,to_status,to_follow_up_on,snoozed_until,calendar_on,recorded_at,1 AS version FROM person_follow_up_actions WHERE owner_key='local'`;
    case "project_template":
      return sql`SELECT id,name,description,created_at,updated_at,version FROM project_templates WHERE owner_key='local'`;
    case "quest_template":
      return sql`SELECT id,project_template_id,title,notes,estimate_minutes,blocked_reason,position,created_at,updated_at,version FROM quest_templates WHERE owner_key='local'`;
    case "recurrence":
      return sql`SELECT id,mode,template_id,template_kind,template_version,target_project_id,timezone,start_date,end_date,frequency,interval,weekdays,month_day,due_offset_days,state,created_at,updated_at,version FROM recurrences WHERE owner_key='local'`;
    case "recurrence_occurrence":
      return sql`SELECT id,recurrence_id,occurrence_key,original_scheduled_on,effective_scheduled_on,effective_due_on,state,instance_project_id,instance_quest_id,created_at,updated_at,version FROM recurrence_occurrences WHERE owner_key='local'`;
    case "product_workflow":
      return sql`SELECT id,workflow_kind,request_id,status,payload,created_at,updated_at,version FROM product_workflows WHERE owner_key='local'`;
    case "activity_event":
      return sql`SELECT id,event_kind,subject_type,subject_id,summary,metadata,occurred_at,1 AS version FROM product_activity_events WHERE owner_key='local'`;
    case "person_relationship":
      return sql`SELECT id,person_id,library_item_id,project_id,quest_id,removed_at,created_at,updated_at,version FROM person_relationships WHERE owner_key='local'`;
    case "movement_review_source":
      return sql`SELECT id,source_id,source_checksum,source_version,source_name,format_version,created_at,1 AS version FROM movement_review_sources WHERE owner_key='local'`;
    case "movement_review_item":
      return sql`SELECT id,content_item_id,canonical_source_item_id,source_id,source_checksum,source_version,occurrence_key,position,raw_text,checked,unresolved_reference,state,archived_from_state,archived_at,created_at,updated_at,version FROM movement_review_items WHERE owner_key='local'`;
    case "movement_review_conversion":
      return sql`SELECT id,review_item_id,target_kind,target_id,source_content_item_id,created_at,1 AS version FROM movement_review_conversions WHERE owner_key='local'`;
    case "habit":
      return sql`SELECT id,title,weekdays,state,archived_at,created_at,updated_at,version FROM habits WHERE owner_key='local'`;
    case "habit_check_in":
      return sql`SELECT id,habit_id,check_in_date,completed,created_at,updated_at,version FROM habit_check_ins WHERE owner_key='local'`;
    case "recurring_task":
      return sql`SELECT id,title,project_id,quest_group_id,timezone,start_date,end_date,frequency,schedule_interval,weekdays,month_day,due_offset_days,state,archived_from_state,archived_at,last_satisfied_on,created_at,updated_at,version FROM recurring_tasks WHERE owner_key='local'`;
    case "recurring_task_occurrence":
      return sql`SELECT id,recurring_task_id,occurrence_key,scheduled_on,due_on,state,completed_at,created_at,updated_at,version FROM recurring_task_occurrences WHERE owner_key='local'`;
  }
}

/** Materialise all current records for a bootstrap snapshot transaction. */
export async function listOfflineRecords(
  sql: SqlExecutor,
): Promise<OfflineRecord[]> {
  const records: OfflineRecord[] = [];
  for (const kind of OFFLINE_KINDS) {
    const rows = await allRowsQuery(sql, kind);
    for (const row of rows) {
      const id = String(row.id);
      records.push(project(kind, id, row));
    }
  }
  const present = new Set(
    records
      .filter((record) => record.kind === "prompt")
      .map((record) => record.id),
  );
  for (const key of WORKFLOW_PROMPT_KEYS) {
    if (!present.has(key)) records.push(defaultPrompt(key)!);
  }
  return records.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );
}
