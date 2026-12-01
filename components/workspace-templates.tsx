"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useRouter } from "next/navigation";
import type { ProjectTemplate, QuestTemplate } from "../lib/db/templates";
import type { Project } from "../lib/workspace";
import { Dialog, requestId } from "./camp";
import {
  field,
  WorkspaceForm,
  WorkspaceWriteError,
  workspaceWrite,
} from "./workspace-form";

type TemplatePanelProps = {
  projects: Project[];
};

type OpenTemplateForm = {
  kind: "project" | "quest";
  opener: HTMLElement | null;
} | null;

const PENDING_APPLY_STORAGE_KEY = "momentum:template-apply-intent:v1";

export type PendingApplyIntent = {
  mode: "project" | "quest";
  templateId: string;
  templateVersion: number;
  targetProjectId: string | null;
  targetProjectVersion: number | null;
  requestId: string;
  projectRequestId?: string;
  questRequestIds: string[];
  childTemplateIds: string[];
};

export function WorkspaceTemplates({ projects }: TemplatePanelProps) {
  const [templateLists, setTemplateLists] = useState<{
    projects: ProjectTemplate[];
    quests: QuestTemplate[];
  }>();
  const [templateQuery, setTemplateQuery] = useState("");
  const [templateKind, setTemplateKind] = useState<"all" | "project" | "quest">(
    "all",
  );
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState<number>();
  const [form, setForm] = useState<OpenTemplateForm>(null);
  const [preview, setPreview] = useState<{
    mode: "project" | "quest";
    id: string;
    version: number;
    opener: HTMLElement | null;
    pendingIntent?: PendingApplyIntent;
  } | null>(null);
  const [pendingIntent, setPendingIntent] = useState<PendingApplyIntent | null>(
    null,
  );
  const [storageNotice, setStorageNotice] = useState("");
  const closeForm = useCallback(() => setForm(null), []);
  const closePreview = useCallback(() => setPreview(null), []);
  const rememberPendingIntent = useCallback((intent: ApplyIntent | null) => {
    const pending = intent ? toPendingApplyIntent(intent) : null;
    setPendingIntent(pending);
    if (typeof window === "undefined") return;
    if (pending) {
      window.sessionStorage.setItem(
        PENDING_APPLY_STORAGE_KEY,
        JSON.stringify(pending),
      );
    } else {
      window.sessionStorage.removeItem(PENDING_APPLY_STORAGE_KEY);
    }
  }, []);
  useEffect(() => {
    void Promise.resolve().then(() => {
      const stored = readPendingApplyIntent();
      if (stored.intent) setPendingIntent(stored.intent);
      if (stored.corrupt)
        setStorageNotice(
          "A saved template apply intent was invalid and has been cleared. Review before starting again.",
        );
    });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function loadTemplates<T>(kind: "projects" | "quests") {
      const response = await fetch(`/api/templates/${kind}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Templates unavailable.");
      return ((await response.json()) as { templates: T[] }).templates;
    }
    void Promise.resolve()
      .then(async () => {
        if (controller.signal.aborted) return;
        const [projects, quests] = await Promise.all([
          loadTemplates<ProjectTemplate>("projects"),
          loadTemplates<QuestTemplate>("quests"),
        ]);
        if (!controller.signal.aborted) setTemplateLists({ projects, quests });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailedAttempt(loadAttempt);
      });
    return () => controller.abort();
  }, [loadAttempt]);
  const reopenPending = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (!pendingIntent) return;
      setPreview({
        mode: pendingIntent.mode,
        id: pendingIntent.templateId,
        version: pendingIntent.templateVersion,
        opener: event.currentTarget,
        pendingIntent,
      });
    },
    [pendingIntent],
  );
  return (
    <section className="workspace-panel" aria-labelledby="templates-heading">
      <div className="workspace-heading">
        <div>
          <p className="eyebrow">Reusable starts</p>
          <h2 id="templates-heading">Templates</h2>
          <p className="workspace-subtitle">
            Review the ordered preview before creating anything.
          </p>
        </div>
        <div className="workspace-actions">
          <button
            className="secondary-button"
            type="button"
            disabled={!templateLists}
            onClick={(event) =>
              setForm({ kind: "project", opener: event.currentTarget })
            }
          >
            New project template
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={!templateLists}
            onClick={(event) =>
              setForm({ kind: "quest", opener: event.currentTarget })
            }
          >
            New quest template
          </button>
        </div>
      </div>
      {pendingIntent && (
        <div className="workspace-notice" role="alert">
          <p>
            An apply request is unresolved. Reopen it to retry the exact saved
            request before starting anything new.
          </p>
          <button
            className="secondary-button"
            type="button"
            onClick={reopenPending}
          >
            Reopen exact apply
          </button>
        </div>
      )}
      {storageNotice && (
        <p className="workspace-notice" role="status">
          {storageNotice}
        </p>
      )}
      {!templateLists ? (
        failedAttempt === loadAttempt ? (
          <div>
            <p role="status">Templates are unavailable.</p>
            <button
              className="secondary-button"
              type="button"
              onClick={() => setLoadAttempt((attempt) => attempt + 1)}
            >
              Retry templates
            </button>
          </div>
        ) : (
          <p role="status">Loading templates…</p>
        )
      ) : !templateLists.projects.length && !templateLists.quests.length ? (
        <p>
          No templates yet. Save an ordered starting point when it is useful.
        </p>
      ) : (
        <>
          <div className="workspace-toolbar template-filters">
            <label>
              <span className="sr-only">Filter templates</span>
              <input
                type="search"
                placeholder="Filter templates…"
                value={templateQuery}
                onChange={(event) =>
                  setTemplateQuery(event.currentTarget.value)
                }
              />
            </label>
            <label>
              <span className="sr-only">Template kind</span>
              <select
                value={templateKind}
                onChange={(event) =>
                  setTemplateKind(
                    event.currentTarget.value as typeof templateKind,
                  )
                }
              >
                <option value="all">All work</option>
                <option value="project">Projects</option>
                <option value="quest">Quests</option>
              </select>
            </label>
          </div>
          <div className="template-list">
            {templateLists.projects
              .filter(
                (template) =>
                  (templateKind === "all" || templateKind === "project") &&
                  template.name
                    .toLocaleLowerCase()
                    .includes(templateQuery.trim().toLocaleLowerCase()),
              )
              .map((template) => (
                <TemplateCard
                  key={`project-${template.id}`}
                  label="Project template"
                  title={template.name}
                  detail={`${template.quests.length} ordered quest${template.quests.length === 1 ? "" : "s"} · ${template.quests
                    .slice(0, 3)
                    .map((quest) => quest.title)
                    .join(" · ")}`}
                  disabled={Boolean(
                    pendingIntent &&
                    (pendingIntent.mode !== "project" ||
                      pendingIntent.templateId !== template.id ||
                      pendingIntent.templateVersion !== template.version),
                  )}
                  onPreview={(opener) =>
                    setPreview({
                      mode: "project",
                      id: template.id,
                      version: template.version,
                      opener,
                      pendingIntent:
                        pendingIntent?.mode === "project" &&
                        pendingIntent.templateId === template.id &&
                        pendingIntent.templateVersion === template.version
                          ? pendingIntent
                          : undefined,
                    })
                  }
                />
              ))}
            {templateLists.quests
              .filter(
                (template) =>
                  (templateKind === "all" || templateKind === "quest") &&
                  template.title
                    .toLocaleLowerCase()
                    .includes(templateQuery.trim().toLocaleLowerCase()),
              )
              .map((template) => (
                <TemplateCard
                  key={`quest-${template.id}`}
                  label="Quest template"
                  title={template.title}
                  detail={`Standalone or add to an active project · ${template.notes || "No notes"}`}
                  disabled={Boolean(
                    pendingIntent &&
                    (pendingIntent.mode !== "quest" ||
                      pendingIntent.templateId !== template.id ||
                      pendingIntent.templateVersion !== template.version),
                  )}
                  onPreview={(opener) =>
                    setPreview({
                      mode: "quest",
                      id: template.id,
                      version: template.version,
                      opener,
                      pendingIntent:
                        pendingIntent?.mode === "quest" &&
                        pendingIntent.templateId === template.id &&
                        pendingIntent.templateVersion === template.version
                          ? pendingIntent
                          : undefined,
                    })
                  }
                />
              ))}
          </div>
        </>
      )}
      {form?.kind === "project" && (
        <WorkspaceForm
          title="New project template"
          repeatable
          opener={form.opener}
          onClose={closeForm}
          submitLabel="Save template"
          onSubmit={async (values, operationId) => {
            const copyProjectId = field(values, "copyProjectId");
            let copied: {
              name?: string;
              description?: string;
              quests?: Array<{
                title: string;
                notes: string;
                estimateMinutes: number | null;
                blockedReason: string | null;
              }>;
            } | null = null;
            if (copyProjectId) {
              const response = await fetch("/api/projects/" + copyProjectId);
              if (!response.ok)
                throw new Error(
                  "Completed project fields could not be loaded.",
                );
              const payload = (await response.json()) as {
                project?: { name: string; description: string };
                quests?: Array<{
                  title: string;
                  notes: string;
                  estimateMinutes: number | null;
                  blockedReason: string | null;
                }>;
              };
              copied = { ...payload.project, quests: payload.quests };
            }
            const titles = field(values, "questTitles")
              .split("\n")
              .map((title) => title.trim())
              .filter(Boolean);
            const { template }: { template: ProjectTemplate } =
              await workspaceWrite("/api/templates/projects", "POST", {
                requestId: operationId,
                name: copied?.name ?? field(values, "name"),
                description:
                  copied?.description ?? field(values, "description"),
                quests: copied?.quests ?? titles.map((title) => ({ title })),
              });
            setTemplateLists(
              (lists) =>
                lists && {
                  ...lists,
                  projects: [
                    template,
                    ...lists.projects.filter(({ id }) => id !== template.id),
                  ],
                },
            );
            return { message: `Created “${template.name}”.` };
          }}
          afterActions={
            <>
              <label>
                Copy from completed project (optional)
                <select name="copyProjectId" defaultValue="">
                  <option value="">Start from blank fields</option>
                  {projects
                    .filter((project) => project.state === "done")
                    .map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Description
                <textarea name="description" rows={3} />
              </label>
              <label>
                Ordered quest titles
                <textarea
                  name="questTitles"
                  rows={5}
                  placeholder="One quest per line"
                  aria-describedby="template-order-help"
                />
              </label>
              <p className="workspace-form-note" id="template-order-help">
                Each line becomes the next quest in the preview order. You can
                also save an empty project template.
              </p>
            </>
          }
        >
          <label>
            Template name
            <input name="name" required maxLength={200} />
          </label>
        </WorkspaceForm>
      )}
      {form?.kind === "quest" && (
        <WorkspaceForm
          title="New quest template"
          repeatable
          opener={form.opener}
          onClose={closeForm}
          submitLabel="Save template"
          onSubmit={async (values, operationId) => {
            const { template }: { template: QuestTemplate } =
              await workspaceWrite("/api/templates/quests", "POST", {
                requestId: operationId,
                title: field(values, "title"),
                notes: field(values, "notes"),
              });
            setTemplateLists(
              (lists) =>
                lists && {
                  ...lists,
                  quests: [
                    template,
                    ...lists.quests.filter(({ id }) => id !== template.id),
                  ],
                },
            );
            return { message: `Created “${template.title}”.` };
          }}
          afterActions={
            <>
              <label>
                Notes
                <textarea name="notes" rows={4} />
              </label>
              <p className="workspace-form-note">
                Apply this template standalone or choose an active project
                during preview.
              </p>
            </>
          }
        >
          <label>
            Quest title
            <input name="title" required maxLength={200} />
          </label>
        </WorkspaceForm>
      )}
      {preview && (
        <TemplatePreview
          mode={preview.mode}
          templateId={preview.id}
          templateVersion={preview.version}
          opener={preview.opener}
          projects={projects}
          pendingIntent={preview.pendingIntent}
          onPendingIntent={rememberPendingIntent}
          onClose={closePreview}
        />
      )}
    </section>
  );
}

function TemplateCard({
  label,
  title,
  detail,
  disabled,
  onPreview,
}: {
  label: string;
  title: string;
  detail: string;
  disabled?: boolean;
  onPreview: (opener: HTMLElement) => void;
}) {
  return (
    <article className="template-card">
      <div>
        <p className="eyebrow">{label}</p>
        <h3>{title}</h3>
        <p className="workspace-subtitle">{detail}</p>
      </div>
      <button
        className="secondary-button"
        type="button"
        disabled={disabled}
        onClick={(event) => onPreview(event.currentTarget)}
      >
        Preview and apply<span className="sr-only"> {title}</span>
      </button>
    </article>
  );
}

type PreviewBody = {
  mode: "project" | "quest";
  template: ProjectTemplate | QuestTemplate;
  targetProject: { id: string; state: string; version: number } | null;
  creates: {
    project: { name: string; description: string } | null;
    quests: Array<{
      templateId: string;
      position: number;
      templateVersion: number;
      title: string;
      notes: string;
      estimateMinutes: number | null;
      blockedReason: string | null;
    }>;
  };
};

type ApplyIntent = {
  payload: Record<string, unknown>;
  previewIdentity: {
    mode: "project" | "quest";
    templateId: string;
    templateVersion: number;
    targetProjectId: string | null;
    targetProjectVersion: number | null;
    children: PreviewBody["creates"]["quests"];
    childTemplateIds: string[];
  };
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function toPendingApplyIntent(intent: ApplyIntent): PendingApplyIntent {
  const payload = intent.payload;
  return {
    mode: intent.previewIdentity.mode,
    templateId: intent.previewIdentity.templateId,
    templateVersion: intent.previewIdentity.templateVersion,
    targetProjectId: intent.previewIdentity.targetProjectId,
    targetProjectVersion: intent.previewIdentity.targetProjectVersion,
    childTemplateIds: intent.previewIdentity.childTemplateIds,
    requestId: String(payload.requestId),
    ...(payload.projectRequestId
      ? { projectRequestId: String(payload.projectRequestId) }
      : {}),
    questRequestIds: (payload.questRequestIds as string[]).map(String),
  };
}

function fromPendingApplyIntent(pending: PendingApplyIntent): ApplyIntent {
  return {
    payload: {
      requestId: pending.requestId,
      mode: pending.mode,
      templateVersion: pending.templateVersion,
      ...(pending.projectRequestId
        ? { projectRequestId: pending.projectRequestId }
        : {}),
      questRequestIds: pending.questRequestIds,
      ...(pending.targetProjectId
        ? {
            targetProjectId: pending.targetProjectId,
            targetProjectVersion: pending.targetProjectVersion,
          }
        : {}),
    },
    previewIdentity: {
      ...pending,
      children: [],
    },
  };
}

function readPendingApplyIntent(): {
  intent: PendingApplyIntent | null;
  corrupt: boolean;
} {
  if (typeof window === "undefined") return { intent: null, corrupt: false };
  const raw = window.sessionStorage.getItem(PENDING_APPLY_STORAGE_KEY);
  if (!raw) return { intent: null, corrupt: false };
  const clearCorrupt = () => {
    window.sessionStorage.removeItem(PENDING_APPLY_STORAGE_KEY);
    return { intent: null, corrupt: true };
  };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return clearCorrupt();
    const value = parsed as Record<string, unknown>;
    const ids = [
      value.templateId,
      value.requestId,
      value.targetProjectId,
      value.projectRequestId,
      ...(Array.isArray(value.questRequestIds) ? value.questRequestIds : []),
      ...(Array.isArray(value.childTemplateIds) ? value.childTemplateIds : []),
    ];
    if (
      (value.mode !== "project" && value.mode !== "quest") ||
      typeof value.templateId !== "string" ||
      typeof value.requestId !== "string" ||
      !UUID.test(value.templateId) ||
      !UUID.test(value.requestId) ||
      (value.mode === "project" &&
        (typeof value.projectRequestId !== "string" ||
          !UUID.test(value.projectRequestId))) ||
      (value.mode === "quest" && value.projectRequestId != null) ||
      (value.mode === "project" && value.targetProjectId != null) ||
      typeof value.templateVersion !== "number" ||
      !Number.isSafeInteger(value.templateVersion) ||
      value.templateVersion < 1 ||
      !ids.every(
        (item) => item == null || (typeof item === "string" && UUID.test(item)),
      ) ||
      (value.targetProjectId != null) !==
        (value.targetProjectVersion != null) ||
      (value.targetProjectVersion != null &&
        (typeof value.targetProjectVersion !== "number" ||
          !Number.isSafeInteger(value.targetProjectVersion) ||
          value.targetProjectVersion < 1)) ||
      !Array.isArray(value.questRequestIds) ||
      (value.mode === "quest" && value.questRequestIds.length !== 1) ||
      !value.questRequestIds.every(
        (item) => typeof item === "string" && UUID.test(item),
      ) ||
      !Array.isArray(value.childTemplateIds) ||
      !value.childTemplateIds.every(
        (item) => typeof item === "string" && UUID.test(item),
      ) ||
      value.questRequestIds.length !== value.childTemplateIds.length
    )
      return clearCorrupt();
    return {
      intent: {
        mode: value.mode,
        templateId: value.templateId as string,
        templateVersion: value.templateVersion as number,
        targetProjectId: (value.targetProjectId as string | null) ?? null,
        targetProjectVersion:
          (value.targetProjectVersion as number | null) ?? null,
        requestId: value.requestId as string,
        projectRequestId: value.projectRequestId as string | undefined,
        questRequestIds: value.questRequestIds as string[],
        childTemplateIds: value.childTemplateIds as string[],
      },
      corrupt: false,
    };
  } catch {
    return clearCorrupt();
  }
}

function TemplatePreview({
  mode,
  templateId,
  templateVersion,
  opener,
  projects,
  pendingIntent,
  onPendingIntent,
  onClose,
}: {
  mode: "project" | "quest";
  templateId: string;
  templateVersion: number;
  opener: HTMLElement | null;
  projects: Project[];
  pendingIntent?: PendingApplyIntent;
  onPendingIntent: (intent: ApplyIntent | null) => void;
  onClose: () => void;
}) {
  const [targetProjectId, setTargetProjectId] = useState(
    pendingIntent?.targetProjectId ?? "",
  );
  const [activeTemplateVersion, setActiveTemplateVersion] =
    useState(templateVersion);
  const [body, setBody] = useState<PreviewBody | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createdResult, setCreatedResult] = useState<{
    projectId: string;
    questId: string;
  } | null>(null);
  const [applyFailure, setApplyFailure] = useState<
    "ambiguous" | "preview-stale" | "apply-stale" | "conflict" | null
  >(null);
  const [hasSavedIntent, setHasSavedIntent] = useState(Boolean(pendingIntent));
  const applyRequest = useRef<ApplyIntent | null>(
    pendingIntent ? fromPendingApplyIntent(pendingIntent) : null,
  );
  const router = useRouter();
  const close = useCallback(() => onClose(), [onClose]);
  const loadPreview = useCallback(async () => {
    setLoading(true);
    setError("");
    setNotice("");
    setApplyFailure(null);
    try {
      const result = await workspaceWrite(
        `/api/templates/${templateId}/preview`,
        "POST",
        {
          mode,
          templateVersion: activeTemplateVersion,
          ...(mode === "quest" && targetProjectId
            ? {
                targetProjectId,
                ...(applyRequest.current?.previewIdentity.targetProjectId ===
                  targetProjectId &&
                applyRequest.current.previewIdentity.targetProjectVersion !=
                  null
                  ? {
                      targetProjectVersion:
                        applyRequest.current.previewIdentity
                          .targetProjectVersion,
                    }
                  : {}),
              }
            : {}),
        },
      );
      setBody(result as PreviewBody);
    } catch (failure) {
      setBody(null);
      const stale =
        failure instanceof WorkspaceWriteError &&
        failure.status === 409 &&
        (failure.message ===
          "The target project changed. Review the latest version." ||
          failure.message ===
            "This template changed. Review the latest version.");
      if (stale) {
        setApplyFailure("preview-stale");
        setError(
          "The saved preview is stale. Retry the exact apply to reconcile its receipt.",
        );
      } else {
        setError(
          failure instanceof Error
            ? failure.message
            : "Preview could not be loaded.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [activeTemplateVersion, mode, targetProjectId, templateId]);

  useEffect(() => {
    void Promise.resolve().then(() => loadPreview());
  }, [loadPreview]);

  async function submitApply(intent: ApplyIntent) {
    if (applying) return;
    setApplying(true);
    setError("");
    setNotice("");
    setHasSavedIntent(true);
    onPendingIntent(intent);
    try {
      const result = await workspaceWrite(
        `/api/templates/${templateId}/apply`,
        "POST",
        intent.payload,
      );
      onPendingIntent(null);
      setHasSavedIntent(false);
      if (mode === "project" && result.projectId && result.questIds?.[0]) {
        setCreatedResult({
          projectId: String(result.projectId),
          questId: String(result.questIds[0]),
        });
        setNotice(
          "Template applied. Open the resulting project or first task below.",
        );
        setApplying(false);
        return;
      }
      if (mode === "project" && result.projectId)
        router.push(`/quests/projects/${result.projectId}`);
      else if (result.questIds?.[0])
        router.push(`/tasks/${result.questIds[0]}`);
      else router.refresh();
      onClose();
    } catch (failure) {
      const stale =
        failure instanceof WorkspaceWriteError &&
        failure.status === 409 &&
        (failure.message ===
          "The target project changed. Review the latest version." ||
          failure.message ===
            "This template changed. Review the latest version.");
      const ambiguous =
        !(failure instanceof WorkspaceWriteError) || failure.status >= 500;
      if (stale) {
        setApplyFailure("apply-stale");
        setError("The preview is stale. Refresh it before applying.");
      } else if (ambiguous) {
        setApplyFailure("ambiguous");
        setError(
          failure instanceof Error
            ? failure.message
            : "The result is unknown. Retry the exact apply before refreshing.",
        );
      } else {
        setApplyFailure(
          failure instanceof WorkspaceWriteError && failure.status === 409
            ? "conflict"
            : null,
        );
        setError(
          failure instanceof Error
            ? failure.message
            : "Template could not be applied.",
        );
      }
    } finally {
      setApplying(false);
    }
  }

  async function apply() {
    if (applying) return;
    const prior = applyRequest.current;
    if (!body && prior) {
      await submitApply(prior);
      return;
    }
    if (!body) return;
    const children = body.creates.quests;
    const childTemplateIds = children.map((child) => child.templateId);
    const targetProjectId = body.targetProject?.id ?? null;
    const targetProjectVersion = body.targetProject?.version ?? null;
    const previewIdentity = {
      mode,
      templateId,
      templateVersion: activeTemplateVersion,
      targetProjectId,
      targetProjectVersion,
      children,
      childTemplateIds,
    } as const;
    const priorIntent = applyRequest.current;
    const samePreview =
      priorIntent &&
      priorIntent.previewIdentity.mode === previewIdentity.mode &&
      priorIntent.previewIdentity.templateId === previewIdentity.templateId &&
      priorIntent.previewIdentity.templateVersion ===
        previewIdentity.templateVersion &&
      priorIntent.previewIdentity.targetProjectId ===
        previewIdentity.targetProjectId &&
      priorIntent.previewIdentity.targetProjectVersion ===
        previewIdentity.targetProjectVersion &&
      JSON.stringify(priorIntent.previewIdentity.childTemplateIds) ===
        JSON.stringify(previewIdentity.childTemplateIds) &&
      (priorIntent.previewIdentity.children.length === 0 ||
        JSON.stringify(priorIntent.previewIdentity.children) ===
          JSON.stringify(previewIdentity.children));
    const applyIdentity =
      priorIntent && (pendingIntent || samePreview)
        ? priorIntent
        : {
            previewIdentity,
            payload: {
              requestId: requestId(),
              mode,
              templateVersion: activeTemplateVersion,
              projectRequestId: mode === "project" ? requestId() : undefined,
              questRequestIds: children.map(() => requestId()),
              ...(mode === "quest" && targetProjectId
                ? { targetProjectId, targetProjectVersion }
                : {}),
            },
          };
    applyRequest.current = applyIdentity;
    await submitApply(applyIdentity);
  }

  const refreshPreview = useCallback(async () => {
    applyRequest.current = null;
    setHasSavedIntent(false);
    setLoading(true);
    setError("");
    setNotice("");
    setApplyFailure(null);
    try {
      const path =
        mode === "project"
          ? "/api/templates/projects"
          : "/api/templates/quests";
      const response = await fetch(path);
      const result = (await response.json().catch(() => null)) as {
        templates?: Array<{ id: string; version: number }>;
        error?: string;
      } | null;
      if (!response.ok || !result || !Array.isArray(result.templates)) {
        throw new Error(
          typeof result?.error === "string"
            ? result.error
            : "The latest template could not be loaded.",
        );
      }
      const latest = result.templates.find(
        (template) => template.id === templateId,
      );
      if (
        !latest ||
        !Number.isSafeInteger(latest.version) ||
        latest.version < 1
      ) {
        throw new Error("The latest template could not be loaded.");
      }
      setActiveTemplateVersion(latest.version);
      if (latest.version === activeTemplateVersion) await loadPreview();
    } catch (failure) {
      setLoading(false);
      setError(
        failure instanceof Error
          ? failure.message
          : "The latest template could not be loaded.",
      );
    }
  }, [activeTemplateVersion, loadPreview, mode, templateId]);

  return (
    <Dialog
      title="Review template preview"
      opener={opener}
      onClose={close}
      wide
      initialFocus="select, button"
    >
      {loading && <p role="status">Loading the latest preview…</p>}
      {error && (
        <div className="workspace-notice" role="alert">
          <p>{error}</p>
          {applyFailure === "apply-stale" && (
            <button
              type="button"
              className="secondary-button"
              onClick={refreshPreview}
              disabled={loading || applying}
            >
              Refresh preview
            </button>
          )}
          {(applyFailure === "ambiguous" || applyFailure === "conflict") && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void apply()}
              disabled={loading || applying}
            >
              Retry exact apply
            </button>
          )}
          {applyFailure === "preview-stale" && !hasSavedIntent && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void refreshPreview()}
              disabled={loading || applying}
            >
              Refresh preview
            </button>
          )}
          {((applyFailure === "preview-stale" && hasSavedIntent) ||
            (!applyFailure && hasSavedIntent)) && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void apply()}
              disabled={loading || applying}
            >
              Retry exact saved apply
            </button>
          )}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {createdResult && (
        <p className="workspace-notice" role="status">
          <a href={"/quests/projects/" + createdResult.projectId}>
            Open resulting project
          </a>
          {" · "}
          <a href={"/tasks/" + createdResult.questId}>
            Open first created task
          </a>
        </p>
      )}
      {body && !loading && (
        <div className="template-preview" aria-live="polite">
          <p className="workspace-subtitle">
            Version {body.template.version} · {body.creates.quests.length}{" "}
            ordered quest
            {body.creates.quests.length === 1 ? "" : "s"}
            {body.targetProject ? ` · ${body.targetProject.state} project` : ""}
          </p>
          {body.creates.project && (
            <p>
              Creates project: <strong>{body.creates.project.name}</strong>
            </p>
          )}
          {(() => {
            const counts = new Map<string, number>();
            for (const quest of body.creates.quests)
              counts.set(quest.title, (counts.get(quest.title) ?? 0) + 1);
            const duplicates = [...counts.entries()].filter(
              ([, count]) => count > 1,
            );
            return duplicates.length ? (
              <p className="workspace-notice" role="status">
                Duplicate titles will be created:{" "}
                {duplicates
                  .map(([title, count]) => title + " (" + count + ")")
                  .join(", ")}
                .
              </p>
            ) : null;
          })()}
          <ol aria-label="Ordered quests">
            {body.creates.quests.map((quest) => (
              <li key={quest.templateId}>
                <strong>{quest.title}</strong>
                {quest.notes && <span> — {quest.notes}</span>}
              </li>
            ))}
          </ol>
          <p className="workspace-form-note">
            Source template provenance is retained on every created record.
          </p>
        </div>
      )}
      <div className="dialog-actions">
        <button
          className="secondary-button"
          type="button"
          onClick={close}
          disabled={applying}
        >
          Cancel
        </button>
        <button
          className="primary-button"
          type="button"
          onClick={() => void apply()}
          disabled={
            !body ||
            loading ||
            applying ||
            Boolean(error) ||
            applyFailure !== null
          }
        >
          {applying ? "Applying…" : "Apply reviewed template"}
        </button>
      </div>
      {mode === "quest" && (
        <label>
          Add to project (optional)
          <select
            value={targetProjectId}
            onChange={(event) => setTargetProjectId(event.currentTarget.value)}
            disabled={
              loading || applying || applyFailure !== null || hasSavedIntent
            }
          >
            <option value="">Standalone quest</option>
            {projects
              .filter((project) => project.state !== "archived")
              .map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
          </select>
        </label>
      )}
    </Dialog>
  );
}
