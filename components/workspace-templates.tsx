"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  projectTemplates: ProjectTemplate[];
  questTemplates: QuestTemplate[];
  projects: Project[];
};

type OpenTemplateForm = {
  kind: "project" | "quest";
  opener: HTMLElement | null;
} | null;

export function WorkspaceTemplates({
  projectTemplates,
  questTemplates,
  projects,
}: TemplatePanelProps) {
  const [form, setForm] = useState<OpenTemplateForm>(null);
  const [preview, setPreview] = useState<{
    mode: "project" | "quest";
    id: string;
    version: number;
    opener: HTMLElement | null;
  } | null>(null);
  const closeForm = useCallback(() => setForm(null), []);
  const closePreview = useCallback(() => setPreview(null), []);
  const router = useRouter();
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
            onClick={(event) =>
              setForm({ kind: "project", opener: event.currentTarget })
            }
          >
            New project template
          </button>
          <button
            className="secondary-button"
            type="button"
            onClick={(event) =>
              setForm({ kind: "quest", opener: event.currentTarget })
            }
          >
            New quest template
          </button>
        </div>
      </div>
      {!projectTemplates.length && !questTemplates.length ? (
        <p>
          No templates yet. Save an ordered starting point when it is useful.
        </p>
      ) : (
        <div className="template-list">
          {projectTemplates.map((template) => (
            <TemplateCard
              key={`project-${template.id}`}
              label="Project template"
              title={template.name}
              detail={`${template.quests.length} ordered quest${template.quests.length === 1 ? "" : "s"}`}
              onPreview={(opener) =>
                setPreview({
                  mode: "project",
                  id: template.id,
                  version: template.version,
                  opener,
                })
              }
            />
          ))}
          {questTemplates.map((template) => (
            <TemplateCard
              key={`quest-${template.id}`}
              label="Quest template"
              title={template.title}
              detail="Standalone or add to an active project"
              onPreview={(opener) =>
                setPreview({
                  mode: "quest",
                  id: template.id,
                  version: template.version,
                  opener,
                })
              }
            />
          ))}
        </div>
      )}
      {form?.kind === "project" && (
        <WorkspaceForm
          title="New project template"
          opener={form.opener}
          onClose={closeForm}
          submitLabel="Save template"
          onSubmit={async (values, operationId) => {
            const titles = field(values, "questTitles")
              .split("\n")
              .map((title) => title.trim())
              .filter(Boolean);
            await workspaceWrite("/api/templates/projects", "POST", {
              requestId: operationId,
              name: field(values, "name"),
              description: field(values, "description"),
              quests: titles.map((title) => ({ title })),
            });
            router.refresh();
          }}
        >
          <label>
            Template name
            <input name="name" required maxLength={200} />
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
            Each line becomes the next quest in the preview order. You can also
            save an empty project template.
          </p>
        </WorkspaceForm>
      )}
      {form?.kind === "quest" && (
        <WorkspaceForm
          title="New quest template"
          opener={form.opener}
          onClose={closeForm}
          submitLabel="Save template"
          onSubmit={async (values, operationId) => {
            await workspaceWrite("/api/templates/quests", "POST", {
              requestId: operationId,
              title: field(values, "title"),
              notes: field(values, "notes"),
            });
            router.refresh();
          }}
        >
          <label>
            Quest title
            <input name="title" required maxLength={200} />
          </label>
          <label>
            Notes
            <textarea name="notes" rows={4} />
          </label>
          <p className="workspace-form-note">
            Apply this template standalone or choose an active project during
            preview.
          </p>
        </WorkspaceForm>
      )}
      {preview && (
        <TemplatePreview
          mode={preview.mode}
          templateId={preview.id}
          templateVersion={preview.version}
          opener={preview.opener}
          projects={projects}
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
  onPreview,
}: {
  label: string;
  title: string;
  detail: string;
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

function TemplatePreview({
  mode,
  templateId,
  templateVersion,
  opener,
  projects,
  onClose,
}: {
  mode: "project" | "quest";
  templateId: string;
  templateVersion: number;
  opener: HTMLElement | null;
  projects: Project[];
  onClose: () => void;
}) {
  const [targetProjectId, setTargetProjectId] = useState("");
  const [body, setBody] = useState<PreviewBody | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [applyFailure, setApplyFailure] = useState<
    "ambiguous" | "stale" | null
  >(null);
  const applyRequest = useRef<ApplyIntent | null>(null);
  const applyFailureRef = useRef<"ambiguous" | "stale" | null>(null);
  const router = useRouter();
  useEffect(() => {
    applyFailureRef.current = applyFailure;
  }, [applyFailure]);
  const close = useCallback(() => {
    if (applyFailureRef.current === "ambiguous") return;
    onClose();
  }, [onClose]);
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
          templateVersion,
          ...(mode === "quest" && targetProjectId ? { targetProjectId } : {}),
        },
      );
      setBody(result as PreviewBody);
    } catch (failure) {
      setBody(null);
      setError(
        failure instanceof Error
          ? failure.message
          : "Preview could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [mode, targetProjectId, templateId, templateVersion]);

  useEffect(() => {
    void Promise.resolve().then(() => loadPreview());
  }, [loadPreview]);

  async function apply() {
    if (!body || applying) return;
    setApplying(true);
    setError("");
    setNotice("");
    const children = body.creates.quests;
    const childTemplateIds = children.map((child) => child.templateId);
    const targetProjectId = body.targetProject?.id ?? null;
    const targetProjectVersion = body.targetProject?.version ?? null;
    const previewIdentity = {
      mode,
      templateId,
      templateVersion,
      targetProjectId,
      targetProjectVersion,
      children,
      childTemplateIds,
    } as const;
    const prior = applyRequest.current;
    const applyIdentity =
      prior &&
      JSON.stringify(prior.previewIdentity) === JSON.stringify(previewIdentity)
        ? prior
        : {
            previewIdentity,
            payload: {
              requestId: requestId(),
              mode,
              templateVersion,
              projectRequestId: mode === "project" ? requestId() : undefined,
              questRequestIds: children.map(() => requestId()),
              ...(mode === "quest" && targetProjectId
                ? { targetProjectId, targetProjectVersion }
                : {}),
            },
          };
    applyRequest.current = applyIdentity;
    try {
      const result = await workspaceWrite(
        `/api/templates/${templateId}/apply`,
        "POST",
        applyIdentity.payload,
      );
      if (result.projectId) router.push(`/quests/projects/${result.projectId}`);
      else if (result.questIds?.[0])
        router.push(`/quests/${result.questIds[0]}`);
      else router.refresh();
      onClose();
    } catch (failure) {
      const stale =
        failure instanceof WorkspaceWriteError &&
        failure.status === 409 &&
        failure.message ===
          "The target project changed. Review the latest version.";
      const ambiguous =
        !(failure instanceof WorkspaceWriteError) || failure.status >= 500;
      if (stale) {
        setApplyFailure("stale");
        setError("The preview is stale. Refresh it before applying.");
      } else if (ambiguous) {
        setApplyFailure("ambiguous");
        setError(
          failure instanceof Error
            ? failure.message
            : "The result is unknown. Retry the exact apply before refreshing.",
        );
      } else {
        setApplyFailure(null);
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

  const refreshPreview = useCallback(() => {
    applyRequest.current = null;
    void loadPreview();
  }, [loadPreview]);

  return (
    <Dialog
      title="Review template preview"
      opener={opener}
      onClose={close}
      wide
      initialFocus="select, button"
    >
      {mode === "quest" && (
        <label>
          Add to project (optional)
          <select
            value={targetProjectId}
            onChange={(event) => setTargetProjectId(event.currentTarget.value)}
            disabled={loading || applying || applyFailure !== null}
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
      {loading && <p role="status">Loading the latest preview…</p>}
      {error && (
        <div className="workspace-notice" role="alert">
          <p>{error}</p>
          {applyFailure === "stale" && (
            <button
              type="button"
              className="secondary-button"
              onClick={refreshPreview}
              disabled={loading || applying}
            >
              Refresh preview
            </button>
          )}
          {applyFailure === "ambiguous" && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void apply()}
              disabled={loading || applying}
            >
              Retry exact apply
            </button>
          )}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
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
    </Dialog>
  );
}
