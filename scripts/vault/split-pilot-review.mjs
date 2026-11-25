import { createHash } from "node:crypto";
import { buildVaultDryRun } from "./dry-run.mjs";

const HASH = /^[0-9a-f]{64}$/u;
const LOCATOR = /^line:(\d+):\d+$/u;
export const SPLIT_PILOT_FORMAT = "momentum-vault-split-preview-v1";

function fail() {
  throw new Error("reviewed-import-split-preview-mismatch");
}

export function requireSplitPilot(report) {
  if (
    report.status !== "awaiting-owner-approval" ||
    !HASH.test(report.acquisitionFingerprint) ||
    !HASH.test(report.repeatDryRunSha256) ||
    !Array.isArray(report.sources) ||
    report.sources.length !== 2
  )
    fail();
  const selection = report.selection;
  let sourceRoles;
  let review;
  if (report.kind === "project-and-task") {
    const quest = selection?.quests?.[0];
    const project = selection?.project;
    if (
      !Array.isArray(selection?.quests) ||
      selection.quests.length !== 1 ||
      !/^task:[0-9a-f]{64}$/u.test(quest?.key) ||
      quest.status !== "ready" ||
      !LOCATOR.test(quest.authoredLinkLocator) ||
      !Array.isArray(selection.origins) ||
      selection.origins.length !== 2 ||
      !selection.origins.some(
        (note) =>
          note?.key === project?.key &&
          note?.sourcePath === project?.sourcePath,
      ) ||
      !selection.origins.some(
        (note) =>
          note?.key === quest.sourceKey &&
          note?.sourcePath === quest.sourcePath,
      ) ||
      project?.sourcePath === quest.sourcePath
    )
      fail();
    sourceRoles = [
      [project?.sourcePath, "selected-project"],
      [quest.sourcePath, "linked-note"],
    ];
    review = {
      taskKeys: [quest.key],
      attachmentPath: null,
      projectLinkLocator: quest.authoredLinkLocator,
      projectLinkSourceKey: quest.sourceKey,
    };
  } else if (report.kind === "media") {
    const attachment = selection?.attachment;
    if (!LOCATOR.test(attachment?.sourceLocator)) fail();
    sourceRoles = [
      [selection?.note?.sourcePath, "linked-note"],
      [attachment.sourcePath, "linked-attachment"],
    ];
    review = {
      taskKeys: [],
      attachmentPath: attachment.sourcePath,
      attachmentLocator: attachment.sourceLocator,
      attachmentMediaType: attachment.mediaType,
    };
  } else fail();
  const closure = sourceRoles.map(([relative, kind]) => {
    const source = report.sources.find((file) => file?.path === relative);
    if (!source) fail();
    return { relative, kind, size: source.size, sha256: source.sha256 };
  });
  return {
    pilotKind: report.kind,
    closure,
    selection: [sourceRoles[0][0]],
    ...review,
  };
}

export async function reproduceSplitPilot(snapshot, approval, review) {
  const isProject = review.pilotKind === "project-and-task";
  const pilotBytes = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      scope: isProject
        ? "split project pilot review"
        : "split media pilot review",
      projectSources: isProject ? review.selection : [],
      quests: [],
    }),
  );
  const report = await buildVaultDryRun(snapshot, pilotBytes);
  const expected = createHash("sha256")
    .update(`${JSON.stringify(report, null, 2)}\n`)
    .digest("hex");
  if (expected !== approval.repeatDryRunSha256) fail();

  const notes = report.records.filter(({ kind }) => kind === "note");
  const matchesNote = ({ key, sourcePath }) =>
    notes.some((row) => row.key === key && row.sourcePath === sourcePath);
  if (isProject) {
    const {
      project,
      origins,
      quests: [quest],
      taskRowsInSource,
    } = approval.selection;
    const tasks = report.records.filter(
      (row) => row.kind === "task" && row.sourcePath === quest.sourcePath,
    );
    const task = tasks.find(({ key }) => key === quest.key);
    const locator = LOCATOR.exec(quest.authoredLinkLocator);
    if (
      notes.length !== 2 ||
      !origins.every(matchesNote) ||
      tasks.length !== taskRowsInSource ||
      task?.task?.toggle !== " " ||
      task.task.text !== quest.title ||
      task.checksum !== quest.sourceTaskChecksum ||
      task.destination.parentKey !== quest.sourceKey ||
      task.task.line !== Number(locator[1]) ||
      !report.relationships.some(
        (edge) =>
          edge.sourceKey === quest.sourceKey &&
          edge.occurrenceLocator === quest.authoredLinkLocator &&
          edge.rawReference === quest.authoredProjectLink &&
          edge.relationType === "link" &&
          edge.status === "resolved" &&
          edge.candidates.length === 1 &&
          edge.candidates[0] === project.key,
      )
    )
      fail();
  } else {
    const { note, attachment } = approval.selection;
    const occurrence = report.attachments.find(
      (row) =>
        row.sourceKey === note.key &&
        row.occurrenceLocator === attachment.sourceLocator,
    );
    if (
      notes.length !== 1 ||
      !matchesNote(note) ||
      occurrence?.status !== "hashed" ||
      occurrence.sourcePath !== attachment.sourcePath ||
      occurrence.size !== attachment.byteSize ||
      ["sha256", "rawReference", "caption", "altText", "displayWidthPx"].some(
        (key) => occurrence[key] !== attachment[key],
      )
    )
      fail();
  }
  return { ...report, review };
}
