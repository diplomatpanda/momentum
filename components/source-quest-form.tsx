"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { field, WorkspaceForm, workspaceWrite } from "./workspace-form";

export type SourceQuestItem = { id: string; title: string; body?: string };
export type SourceQuestProject = { id: string; title: string };

/**
 * The one source-linked task form used by Library details and capture
 * follow-up. The source endpoint remains the authority for idempotent replay
 * and source/project validation.
 */
export function SourceQuestForm({
  sourceItem,
  projects,
  defaultProjectId,
  discoverVersion,
  opener,
  onClose,
  onDismiss,
  onCreated,
  dialogTitle = "Make task",
  fieldsAfterActions = false,
}: {
  sourceItem: SourceQuestItem;
  projects: SourceQuestProject[];
  defaultProjectId?: string;
  discoverVersion?: number;
  opener: HTMLElement | null;
  onClose: () => void;
  onDismiss?: () => void;
  onCreated?: (href: string) => void;
  dialogTitle?: string;
  fieldsAfterActions?: boolean;
}) {
  const router = useRouter();
  const [passage, setPassage] = useState("");
  const optionalFields = (
    <>
      <label>
        Project
        <select name="projectId" defaultValue={defaultProjectId ?? ""}>
          <option value="">No project</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.title}
            </option>
          ))}
        </select>
      </label>
      {sourceItem.body && (
        <details>
          <summary>Include a source passage in task notes</summary>
          <label>
            Source text
            <textarea
              readOnly
              value={sourceItem.body}
              onSelect={(e) => {
                const input = e.currentTarget;
                if (input.selectionEnd > input.selectionStart)
                  setPassage(
                    input.value.slice(input.selectionStart, input.selectionEnd),
                  );
              }}
            />
          </label>
          <label>
            Selected passage
            <textarea name="passage" readOnly value={passage} />
          </label>
          {passage && (
            <button type="button" onClick={() => setPassage("")}>
              Clear passage
            </button>
          )}
        </details>
      )}
      <p className="workspace-form-note">
        Source attached:{" "}
        <Link href={`/library/${encodeURIComponent(sourceItem.id)}`}>
          {sourceItem.title}
        </Link>
      </p>
    </>
  );
  return (
    <WorkspaceForm
      title={dialogTitle}
      opener={opener}
      onClose={onClose}
      onDismiss={onDismiss}
      submitLabel="Create task"
      onSubmit={async (values) => {
        const { quest } = await workspaceWrite(
          `/api/library/${encodeURIComponent(sourceItem.id)}/quest`,
          "POST",
          {
            title: field(values, "title"),
            passage: field(values, "passage") || undefined,
            projectId: field(values, "projectId") || null,
            ...(discoverVersion === undefined
              ? {}
              : { fromDiscover: true, version: discoverVersion }),
          },
        );
        const href = `/tasks/${quest.id}`;
        if (onCreated) onCreated(href);
        else router.push(href);
      }}
      afterActions={fieldsAfterActions ? optionalFields : undefined}
    >
      <label>
        Title
        <input
          name="title"
          defaultValue={sourceItem.title}
          required
          maxLength={200}
        />
      </label>
      {!fieldsAfterActions && optionalFields}
    </WorkspaceForm>
  );
}
