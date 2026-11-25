import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildVaultDryRun } from "../scripts/vault/dry-run.mjs";

export const sha256 = (contents) =>
  createHash("sha256").update(contents).digest("hex");

export async function createSplitPilotFixture(root, kind) {
  const snapshot = join(root, "snapshot");
  const projectPath = "projects/Split Project.md";
  const taskPath = "notes/Weekly List.md";
  const mediaPath = "notes/Media Source.md";
  const assetPath = "attachments/pilot.png";
  const taskLink = `[[${projectPath}]]`;
  const asset = await readFile(
    new URL("./fixtures/vault-inventory/attachments/tiny.png", import.meta.url),
  );
  const isProject = kind === "project-and-task";
  const files = isProject
    ? [
        [projectPath, "# Split Project\n\nOriginal project description.\n"],
        [
          taskPath,
          `# Weekly List\n\n- [ ] Approved fixture task ${taskLink}\n- [ ] Excluded fixture task ${taskLink}\n`,
        ],
      ]
    : [
        [
          mediaPath,
          `# Media Source\n\n![[${assetPath}|220]]\n\n![[${assetPath}|280]]\n\n- [ ] Excluded media task\n`,
        ],
        [assetPath, asset],
      ];
  for (const [path, bytes] of files) {
    const target = join(snapshot, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  const mapping = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      scope: isProject
        ? "split project pilot review"
        : "split media pilot review",
      projectSources: isProject ? [projectPath] : [],
      quests: [],
    }),
  );
  const report = await buildVaultDryRun(snapshot, mapping);
  const sources = report.source.files.map(({ path, size, sha256 }) => ({
    path,
    size,
    sha256,
  }));
  const acquisitionFingerprint = sha256(JSON.stringify(sources));
  const acquisitionFile = join(root, "acquisition.json");
  await writeFile(
    acquisitionFile,
    JSON.stringify({
      version: 1,
      files: sources,
      fingerprint: acquisitionFingerprint,
    }),
  );
  const note = (path) => {
    const { key, sourcePath } = report.records.find(
      (row) => row.kind === "note" && row.sourcePath === path,
    );
    return { key, sourcePath };
  };
  let selection;
  if (isProject) {
    const project = note(projectPath);
    const origin = note(taskPath);
    const tasks = report.records.filter(
      (row) => row.kind === "task" && row.sourcePath === taskPath,
    );
    const selected = tasks.find((row) =>
      row.task.text.startsWith("Approved fixture task"),
    );
    const edge = report.relationships.find(
      (row) =>
        row.sourceKey === origin.key &&
        row.occurrenceLocator.startsWith(`line:${selected.task.line}:`),
    );
    selection = {
      project,
      origins: [project, origin],
      quests: [
        {
          key: selected.key,
          title: selected.task.text,
          status: "ready",
          sourceKey: origin.key,
          sourcePath: origin.sourcePath,
          sourceTaskChecksum: selected.checksum,
          authoredProjectLink: edge.rawReference,
          authoredLinkLocator: edge.occurrenceLocator,
        },
      ],
      taskRowsInSource: tasks.length,
    };
  } else {
    const {
      sourcePath,
      sha256,
      size,
      occurrenceLocator,
      rawReference,
      caption,
      altText,
      displayWidthPx,
    } = report.attachments[1];
    selection = {
      note: note(mediaPath),
      attachment: {
        sourcePath,
        sha256,
        byteSize: size,
        mediaType: "image/png",
        sourceLocator: occurrenceLocator,
        rawReference,
        caption,
        altText,
        displayWidthPx,
      },
    };
  }
  const approval = {
    format: "momentum-vault-split-preview-v1",
    status: "awaiting-owner-approval",
    kind,
    acquisitionFingerprint,
    toolRevision: "0".repeat(40),
    repeatDryRunSha256: sha256(`${JSON.stringify(report, null, 2)}\n`),
    sources,
    selection,
  };
  const manifest = join(root, "split.json");
  const bytes = JSON.stringify(approval);
  await writeFile(manifest, bytes);
  const manifestChecksum = sha256(bytes);
  const source = [
    "--snapshot",
    snapshot,
    "--manifest",
    manifest,
    "--manifest-checksum",
    manifestChecksum,
  ];
  return {
    source,
    snapshot,
    approval,
    manifest,
    manifestChecksum,
    acquisitionFile,
  };
}
