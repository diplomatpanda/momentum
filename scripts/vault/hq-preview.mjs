import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { classifyNote as classifyHqNote } from "./hq-note-classification.mjs";

const FORMAT = "momentum-hq-migration-preview-v1";
const EXCLUDED = new Set([
  ".obsidian",
  ".trash",
  ".git",
  "node_modules",
  "__pycache__",
]);

const clean = (value) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .trim();
const normalize = (value) =>
  clean(value).replaceAll("\\", "/").replace(/^\/+/, "").replace(/\/+/g, "/");
const lower = (value) => normalize(value).toLocaleLowerCase("en-US");
const sha = (value) => createHash("sha256").update(value).digest("hex");
const sourceKey = (kind, value) => `${kind}:${sha(`${kind}\0${lower(value)}`)}`;
const ext = (value) => path.posix.extname(lower(value)).slice(1);
const titleFromPath = (value) =>
  path.posix.basename(normalize(value), path.posix.extname(normalize(value)));
const sortBy = (key) => (a, b) =>
  String(a[key]).localeCompare(String(b[key]), "en-US");
const ACTION_VERB =
  /^(?:add|buy|call|check|clean|complete|create|decide|email|finish|find|fix|install|learn|make|move|open|order|plan|read|research|review|schedule|send|set|take|update|visit|watch|write)\b/iu;
const SENSITIVE_REVIEW =
  /(?:^|[\/ ])(?:credential|credentials|secret|secrets|password|passcode|token|api[ -]?key|private[ -]?key|auth|authentication|oauth|credit[ -]?card|financial|bank|account|seed[ -]?phrase|recovery[ -]?phrase)(?:$|[\/ ._-])/iu;
const isPromotionCandidate = (title, catalogTitles = new Set()) => {
  const normalizedTitle = clean(title)
    .replace(/\s+➕.*$/u, "")
    .trim();
  const catalogMatch = catalogTitles.has(
    normalizedTitle.toLocaleLowerCase("en-US"),
  );
  const explicitSignal =
    /#(?:project|subproject|quest)\//iu.test(normalizedTitle) ||
    /\b(?:project|quest|initiative|program|campaign|workspace|portfolio)\b/iu.test(
      normalizedTitle,
    );
  return Boolean(
    (catalogMatch || explicitSignal) && !ACTION_VERB.test(normalizedTitle),
  );
};

function parseScalar(value) {
  const text = clean(value);
  if (!text) return "";
  if (
    (text.startsWith("[") && text.endsWith("]")) ||
    (text.startsWith("{") && text.endsWith("}"))
  ) {
    try {
      return JSON.parse(text.replaceAll("'", '"'));
    } catch {
      /* preserve source text */
    }
  }
  return text.replace(/^['"]|['"]$/g, "");
}

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
  if (!match) return { fields: {}, body: text, hasFrontmatter: false };
  const fields = {};
  let activeArray = null;
  for (const line of match[1].split(/\r?\n/u)) {
    const item = /^([A-Za-z][\w -]*):\s*(.*)$/u.exec(line);
    if (item) {
      activeArray = null;
      fields[item[1].trim().toLowerCase()] = parseScalar(item[2]);
    } else if (activeArray && /^\s*-\s+(.+)$/u.test(line)) {
      fields[activeArray].push(parseScalar(/^\s*-\s+(.+)$/u.exec(line)[1]));
    }
    if (
      item &&
      !item[2].trim() &&
      /^(tags|aliases|topics|keywords)$/u.test(item[1].trim().toLowerCase())
    ) {
      fields[item[1].trim().toLowerCase()] = [];
      activeArray = item[1].trim().toLowerCase();
    }
  }
  return { fields, body: text.slice(match[0].length), hasFrontmatter: true };
}

function asList(value) {
  return Array.isArray(value)
    ? value.map(clean).filter(Boolean)
    : value
      ? [clean(value)]
      : [];
}

function checkboxRows(body, sourcePath) {
  const rows = [];
  const lines = body.split(/\r?\n/u);
  lines.forEach((line, index) => {
    const match = /^\s*(?:[-*+] |\d+[.)] )\[([^\]])\]\s*(.*?)\s*$/u.exec(line);
    if (!match) return;
    const checked = ["x", "X", "✓", "✔"].includes(match[1]);
    const rawTitle = clean(match[2]);
    const idMarker = (rawTitle.match(/🆔\s*([^\s]+)/u) ?? [])[1] ?? null;
    const blockedBy = (rawTitle.match(/⛔\s*([^\s]+)/u) ?? [])[1] ?? null;
    const createdDate =
      (rawTitle.match(/➕\s*(\d{4}-\d{2}-\d{2})/u) ?? [])[1] ?? null;
    const targetStartDate =
      (rawTitle.match(/🛫\s*(\d{4}-\d{2}-\d{2})/u) ?? [])[1] ?? null;
    const dueDate =
      (rawTitle.match(/📅\s*(\d{4}-\d{2}-\d{2})/u) ?? [])[1] ?? null;
    const scheduledDate =
      (rawTitle.match(/⏳\s*(\d{4}-\d{2}-\d{2})/u) ?? [])[1] ?? null;
    const title = rawTitle
      .replace(/\s+(?:🛫|📅|➕|⏳|🆔|⛔)\s*[^\s]+/gu, "")
      .trim();
    const identity = idMarker
      ? `id:${idMarker}`
      : `text:${lower(title).replace(/\s+/g, " ")}`;
    rows.push({
      sourcePath,
      line: index + 1,
      rawTitle,
      title,
      checked,
      identity,
      key: sourceKey("task", `${sourcePath}#${identity}`),
      scheduled: Boolean(scheduledDate || targetStartDate || dueDate),
      scheduledDate,
      targetStartDate,
      dueDate,
      createdDate,
      blocked: Boolean(blockedBy) || /\bblocked\b|blocker::/iu.test(rawTitle),
      blockedBy,
      blockedBySourceKey: blockedBy
        ? sourceKey("task", `${sourcePath}#id:${blockedBy}`)
        : null,
      idMarker,
    });
  });
  const occurrences = new Map();
  for (const row of rows)
    occurrences.set(row.key, (occurrences.get(row.key) ?? 0) + 1);
  for (const row of rows)
    row.duplicateIdentity = (occurrences.get(row.key) ?? 0) > 1;
  return rows;
}

function projectRows(body, sourcePath) {
  let section = "";
  const rows = [];
  const lines = body.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = /^##\s+(.+)$/u.exec(line);
    if (heading) {
      section = clean(heading[1]);
      continue;
    }
    if (
      !["Project Areas", "Projects", "Sub-Projects", "Tasks"].includes(section)
    )
      continue;
    const match =
      /^\s*-\s*\[[^\]]\]\s*(?:\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\])?(.*)$/u.exec(
        line,
      );
    if (!match) continue;
    const title = clean(match[1] ?? match[2]).replace(
      /\s+#(?:project|subproject|area)\/[^\s]+.*$/iu,
      "",
    );
    if (!title) continue;
    const continuation =
      lines[index + 1] &&
      /^\s*#(?:project|subproject|area)\//iu.test(lines[index + 1])
        ? lines[++index]
        : "";
    const tags = [
      ...`${line} ${continuation}`.matchAll(/#([\w-]+)(?:\/([^\s]+))?/gu),
    ].map((item) => (item[2] ? `${item[1]}/${item[2]}` : item[1]));
    const projectTag =
      tags.find((tag) => tag.startsWith("project/"))?.slice(8) ?? null;
    const subprojectTag =
      tags.find((tag) => tag.startsWith("subproject/"))?.slice(11) ?? null;
    const areaTag =
      tags.find((tag) => tag.startsWith("area/"))?.slice(5) ?? null;
    const kind =
      section === "Project Areas"
        ? "area"
        : section === "Sub-Projects"
          ? "subproject"
          : section === "Projects"
            ? "project"
            : "task";
    rows.push({
      key: sourceKey(kind, `${sourcePath}#${section}:${title}`),
      kind,
      title,
      section,
      line: index + 1,
      projectTag,
      subprojectTag,
      areaTag,
      tags,
      sourcePath,
    });
  }
  return rows;
}

function markdownLinks(body) {
  const links = [];
  for (const match of body.matchAll(
    /!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]|\[[^\]]*\]\((https?:\/\/[^)]+)\)/gu,
  ))
    links.push(clean(match[1] ?? match[2]));
  return [...new Set(links)];
}

function sensitiveReviewFor(relativePath, title, fields = {}) {
  const metadata = [
    fields.type,
    fields.format,
    fields.tags,
    fields.topics,
    fields.keywords,
  ]
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .join(" ");
  return SENSITIVE_REVIEW.test(`${relativePath} ${title} ${metadata}`);
}

async function collectFiles(root) {
  const files = [];
  async function visit(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || EXCLUDED.has(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(filename);
      else if (
        entry.isFile() &&
        path.extname(entry.name).toLowerCase() !== ".pyc"
      )
        files.push(filename);
    }
  }
  await visit(root);
  return files.sort((a, b) =>
    normalize(path.relative(root, a)).localeCompare(
      normalize(path.relative(root, b)),
      "en-US",
    ),
  );
}

async function hashedSourceSet(root) {
  const entries = new Map();
  for (const filename of await collectFiles(path.resolve(root))) {
    const relativePath = normalize(path.relative(root, filename));
    const raw = await fs.readFile(filename);
    entries.set(lower(relativePath), {
      path: relativePath,
      size: raw.byteLength,
      sha256: createHash("sha256").update(raw).digest("hex"),
    });
  }
  return entries;
}

export async function buildHqPreview(
  vaultRoot,
  { snapshotRoot = null, dryRun = null } = {},
) {
  const root = path.resolve(vaultRoot);
  const files = await collectFiles(root);
  const records = [];
  const allSourceFiles = [];
  const projectStore = [];
  const masterTasks = [];
  const reviewRows = [];
  let bytes = 0;
  for (const filename of files) {
    const relativePath = normalize(path.relative(root, filename));
    const raw = await fs.readFile(filename);
    bytes += raw.byteLength;
    const digest = createHash("sha256").update(raw).digest("hex");
    allSourceFiles.push({
      path: relativePath,
      size: raw.byteLength,
      sha256: digest,
      extension: ext(relativePath),
      disposition: /\.md$/iu.test(relativePath) ? "candidate" : "source-only",
    });
    if (relativePath.toLocaleLowerCase().endsWith(".md")) {
      const text = raw.toString("utf8");
      const { fields, body, hasFrontmatter } = parseFrontmatter(text);
      const archived =
        /^(?:80 - archives|archive(?:s)?)(?:\/|$)/iu.test(relativePath) ||
        /\/archives?(?:\/|$)/iu.test(relativePath);
      const tasks = checkboxRows(text, relativePath);
      const sourceOnly =
        /(?:^|\/)(?:views|templates)(?:\/|$)/iu.test(relativePath) ||
        /(?:store|list plain|this week)\.md$/iu.test(relativePath) ||
        /^(?:01 - Master Task List\/01 - Master Task List|02 - Project List\/02 - Project List|03 - Review List\/03 - Review List|11 - Dashboards\/11 - Dashboards)\.md$/iu.test(
          relativePath,
        );
      const title = titleFromPath(relativePath);
      const sensitiveReview = sensitiveReviewFor(relativePath, title, fields);
      const mediaCount = (
        body.match(
          /!?(?:\[\[[^\]]+\.(?:png|jpe?g|gif|webp|heic)\]\]|!\[[^\]]*\]\([^)]*\))/giu,
        ) ?? []
      ).length;
      const item = {
        key: sourceKey("note", relativePath),
        path: relativePath,
        title,
        sha256: digest,
        size: raw.byteLength,
        archived,
        hasFrontmatter,
        sensitiveReview,
        disposition: sourceOnly
          ? "source-only"
          : sensitiveReview
            ? "sensitive-review"
            : "candidate",
        subtypes: classifyHqNote({
          relativePath,
          title,
          fields,
          body,
          archived,
          mediaCount,
        }),
        fields,
        links: markdownLinks(body),
        taskCount: tasks.length,
        mediaCount,
      };
      records.push(item);
      if (/^02 - project list\//iu.test(relativePath))
        projectStore.push(...projectRows(body, relativePath));
      if (
        /^01 - master task list\/01 - master task store\.md$/iu.test(
          relativePath,
        )
      )
        masterTasks.push(...tasks);
      if (/^03 - review list\//iu.test(relativePath)) reviewRows.push(...tasks);
    }
  }
  const areas = projectStore
    .filter((row) => row.kind === "area")
    .map((row) => ({
      ...row,
      projectCount: projectStore.filter(
        (candidate) =>
          candidate.kind === "project" &&
          candidate.areaTag === row.title.toLowerCase().replaceAll(" ", "-"),
      ).length,
    }));
  const contextPages = records.filter((record) =>
    /^12 - efforts\/projects\//iu.test(record.path),
  );
  const contextPageFor = (row) =>
    contextPages.find((page) =>
      row.kind === "subproject"
        ? asList(page.fields.subproject)
            .map(lower)
            .includes(lower(row.subprojectTag))
        : asList(page.fields.project)
            .map(lower)
            .includes(lower(row.projectTag)) && !page.fields.subproject,
    ) ?? null;
  const projectRowsOnly = projectStore.filter((row) =>
    ["project", "subproject"].includes(row.kind),
  );
  const topLevelBySlug = new Map(
    projectRowsOnly
      .filter((row) => row.kind === "project")
      .flatMap((row) => [
        [row.projectTag, row],
        [row.title.toLowerCase().replaceAll(" ", "-"), row],
      ])
      .filter(([slug]) => slug),
  );
  const subprojectBySlug = new Map(
    projectRowsOnly
      .filter((row) => row.kind === "subproject")
      .flatMap((row) => [
        [row.subprojectTag, row],
        [row.title.toLowerCase().replaceAll(" ", "-"), row],
      ])
      .filter(([slug]) => slug),
  );
  const areaBySlug = new Map(
    areas.flatMap((row) => [
      [row.title.toLowerCase().replaceAll(" ", "-"), row],
    ]),
  );
  const sourceHashByPath = new Map(
    records.map((record) => [lower(record.path), record.sha256]),
  );
  const catalogState = (context) => {
    const value = clean(
      context?.fields.status ?? context?.fields.state,
    ).toLowerCase();
    if (
      [
        "archived",
        "completed",
        "done",
        "paused",
        "on-hold",
        "on hold",
      ].includes(value)
    )
      return value === "completed"
        ? "done"
        : value.replace("on hold", "on-hold");
    return "idea";
  };
  const projects = projectRowsOnly.map((row) => {
    const context = contextPageFor(row);
    const topLevel =
      row.kind === "subproject" ? topLevelBySlug.get(row.projectTag) : null;
    return {
      ...row,
      sourceChecksum: sourceHashByPath.get(lower(row.sourcePath)) ?? null,
      parentSourceKey: topLevel?.key ?? null,
      areaSourceKey:
        areaBySlug.get(row.areaTag)?.key ??
        (topLevel ? (areaBySlug.get(topLevel.areaTag)?.key ?? null) : null),
      status: catalogState(context),
      contextPath: context?.path ?? null,
      contextChecksum: context?.sha256 ?? null,
      contextMatch: Boolean(context),
    };
  });
  const linkedTasks = projectStore
    .filter((row) => row.kind === "task")
    .map((row) => {
      const child = subprojectBySlug.get(row.subprojectTag);
      const parent = topLevelBySlug.get(row.projectTag);
      return {
        ...row,
        sourceOccurrenceKey: row.key,
        projectSourceKey: child?.key ?? parent?.key ?? null,
        projectSlug: row.subprojectTag ?? row.projectTag ?? null,
        disposition: "task",
        weeklyCandidate: true,
      };
    });
  const inboxFiles = records.filter((record) =>
    /^01 - master task list\/01 - inbox store\.md$/iu.test(record.path),
  );
  const inboxRows = [];
  for (const record of inboxFiles) {
    const filename = path.join(root, record.path.replaceAll("/", path.sep));
    const text = await fs.readFile(filename, "utf8");
    inboxRows.push(...checkboxRows(text, record.path));
  }
  const catalogTitles = new Set(
    projectStore
      .filter((row) => ["project", "subproject"].includes(row.kind))
      .flatMap((row) => [
        row.title.toLocaleLowerCase("en-US"),
        row.projectTag,
        row.subprojectTag,
      ])
      .filter(Boolean),
  );
  const master = masterTasks.concat(inboxRows).map((task) => ({
    ...task,
    disposition: "task",
    promotion: isPromotionCandidate(task.title, catalogTitles)
      ? "review-promotion"
      : "none",
    weeklyCandidate: !task.checked && !task.blocked,
  }));
  const reviews = reviewRows.map((row) => ({
    ...row,
    disposition: "note-review",
    weeklyCandidate: true,
  }));
  reviews.forEach((row, index) => {
    row.occurrencePosition = index + 1;
  });
  const sourceFiles = allSourceFiles;
  const fingerprint = sha(JSON.stringify(sourceFiles));
  let snapshotDelta = null;
  if (snapshotRoot) {
    const baseline = await hashedSourceSet(path.resolve(snapshotRoot));
    const current = new Map(
      sourceFiles.map((file) => [lower(file.path), file]),
    );
    const added = [...current.keys()].filter((key) => !baseline.has(key));
    const removed = [...baseline.keys()].filter((key) => !current.has(key));
    const changed = [...current.keys()].filter(
      (key) =>
        baseline.has(key) &&
        (baseline.get(key).sha256 !== current.get(key).sha256 ||
          baseline.get(key).size !== current.get(key).size),
    );
    snapshotDelta = {
      baselineFileCount: baseline.size,
      currentFileCount: current.size,
      added,
      removed,
      changed,
      addedCount: added.length,
      removedCount: removed.length,
      changedCount: changed.length,
    };
  }
  const decisions = [
    {
      id: "master-task-promotions",
      status: master.some((task) => task.promotion === "review-promotion")
        ? "needs-review"
        : "clear",
      count: master.filter((task) => task.promotion === "review-promotion")
        .length,
      description:
        "Review project-like master-list rows before promoting them.",
    },
    {
      id: "unmatched-project-pages",
      status: "needs-review",
      count: projects.filter((row) => !row.contextMatch).length,
      description:
        "Reconcile catalog project rows with their context pages and preserve unmatched originals.",
    },
    {
      id: "unsupported-queries",
      status: "preserve",
      count: records.filter(
        (record) =>
          /query|dataview|tasks/iu.test(record.path) ||
          record.subtypes.includes("reference"),
      ).length,
      description:
        "Keep plugin queries as inert source evidence until a native mapping is reviewed.",
    },
    {
      id: "sensitive-note-holds",
      status: "needs-review",
      count: records.filter((record) => record.sensitiveReview).length,
      description:
        "Hold credential-like source Notes and graph links until the owner explicitly opts in. Preserve original bytes and any existing native record.",
    },
  ];
  const proposedTasks = [...linkedTasks, ...master];
  const taskOccurrences = new Map();
  for (const task of proposedTasks)
    taskOccurrences.set(task.key, (taskOccurrences.get(task.key) ?? 0) + 1);
  for (const task of proposedTasks)
    task.duplicateIdentity = Boolean(
      task.duplicateIdentity || (taskOccurrences.get(task.key) ?? 0) > 1,
    );
  const prefixMembers = new Map();
  for (const task of master) {
    const prefix = /^(?<prefix>[^-]{2,30})\s+-\s+/u
      .exec(task.title)
      ?.groups?.prefix?.trim()
      .toLocaleLowerCase("en-US");
    if (prefix)
      prefixMembers.set(prefix, [
        ...(prefixMembers.get(prefix) ?? []),
        task.key,
      ]);
  }
  const questGroups = [...prefixMembers.entries()]
    .filter(([, memberTaskKeys]) => memberTaskKeys.length > 1)
    .map(([prefix, memberTaskKeys]) => {
      const sourcePath =
        master.find((task) => memberTaskKeys.includes(task.key))?.sourcePath ??
        null;
      return {
        prefix,
        key: sourceKey("quest-group", prefix),
        sourcePath,
        sourceChecksum: sourceHashByPath.get(lower(sourcePath)) ?? null,
        memberTaskKeys,
        status: "needs-review",
        reason:
          "Shared textual prefix suggests a Quest grouping; owner confirmation is required.",
      };
    });
  const preview = {
    format: FORMAT,
    version: 1,
    generatedAt: new Date().toISOString(),
    source: {
      root,
      snapshotRoot: snapshotRoot ? path.resolve(snapshotRoot) : null,
      fileCount: files.length,
      bytes,
      fingerprint,
      dryRunFingerprint: dryRun?.source?.fingerprint ?? null,
      snapshotDelta,
    },
    summary: {
      files: files.length,
      markdown: records.length,
      areas: areas.length,
      projects: projects.filter((row) => row.kind === "project").length,
      subprojects: projects.filter((row) => row.kind === "subproject").length,
      linkedTasks: linkedTasks.length,
      masterTasks: master.length,
      reviewRows: reviews.length,
      notes: records.filter(
        (record) => !record.archived && record.disposition !== "source-only",
      ).length,
      sourceOnlyNotes: records.filter(
        (record) => record.disposition === "source-only",
      ).length,
      archivedNotes: records.filter((record) => record.archived).length,
      resources: records.filter(
        (record) =>
          record.disposition !== "source-only" &&
          record.subtypes.includes("resource"),
      ).length,
      mediaNotes: records.filter((record) => record.mediaCount > 0).length,
      questGroupCandidates: questGroups.length,
      duplicateTaskIdentities: proposedTasks.filter(
        (task) => task.duplicateIdentity,
      ).length,
      dryRunRelationships: dryRun?.counts?.relationships ?? 0,
      dryRunAttachments: dryRun?.counts?.attachments ?? 0,
      dryRunUnresolved: dryRun?.counts?.unresolved ?? 0,
      dryRunCollisions: dryRun?.counts?.collisions ?? 0,
    },
    sourceFiles,
    areas: areas.sort(sortBy("title")),
    projects: projects.sort(sortBy("title")),
    tasks: proposedTasks.sort(sortBy("title")),
    questGroups,
    reviews: reviews.sort(sortBy("title")),
    notes: records.sort(sortBy("path")),
    decisions,
  };
  if (dryRun) {
    preview.dryRunEvidence = {
      batch: dryRun.batch ?? null,
      counts: dryRun.counts ?? null,
      relationships: Array.isArray(dryRun.relationships)
        ? dryRun.relationships
        : [],
      attachments: Array.isArray(dryRun.attachments) ? dryRun.attachments : [],
      unresolved: Array.isArray(dryRun.unresolved) ? dryRun.unresolved : [],
      collisions: Array.isArray(dryRun.collisions) ? dryRun.collisions : [],
    };
  }
  return preview;
}

export function portableHqPreview(preview) {
  return {
    format: FORMAT,
    version: 1,
    source: {
      fileCount: preview.source.fileCount,
      bytes: preview.source.bytes,
      fingerprint: preview.source.fingerprint,
      dryRunFingerprint: preview.source.dryRunFingerprint,
    },
    summary: preview.summary,
    decisions: preview.decisions,
  };
}

export function ownerDecisionMarkdown(preview) {
  const lines = [
    "# HQ migration decisions",
    "",
    `Preview fingerprint: ${preview.source.fingerprint}`,
    "",
    "The following items require owner review before applying native records.",
    "",
  ];
  const promotions = preview.tasks.filter(
    (task) => task.promotion === "review-promotion",
  );
  lines.push("## Master-list promotion candidates", "");
  if (!promotions.length) lines.push("No candidates detected.", "");
  for (const task of promotions)
    lines.push(
      `- [ ] **${task.title}** — promote to a Project or Quest? Source key \`${task.key}\`; ${task.sourcePath}:${task.line}.`,
      "",
    );
  lines.push("## Quest-group candidates", "");
  if (!preview.questGroups.length)
    lines.push("No shared-prefix groups detected.", "");
  for (const group of preview.questGroups)
    lines.push(
      `- [ ] **${group.prefix}** — group ${group.memberTaskKeys.length} Tasks into one Quest? Group key \`${group.key}\`; members ${group.memberTaskKeys.map((key) => `\`${key}\``).join(", ")}.`,
      "",
    );
  lines.push("## Project context exceptions", "");
  for (const project of preview.projects.filter((item) => !item.contextMatch))
    lines.push(
      `- [ ] **${project.title}** — no matching context page found. Source key \`${project.key}\`; ${project.sourcePath}.`,
      "",
    );
  lines.push("## Canonical Note matches requiring review", "");
  const noteMatches = preview.notes.filter(
    (note) => note.reconciliation?.status === "review",
  );
  if (!noteMatches.length)
    lines.push("No name-only or missing canonical Note matches detected.", "");
  for (const note of noteMatches) {
    const candidates = note.reconciliation?.candidates ?? [];
    const candidateText = candidates.length
      ? candidates.map((id) => `\`${id}\``).join(", ")
      : "none";
    lines.push(
      `- [ ] **${note.title}** — held for ${note.reconciliation.reason ?? "canonical-match review"}; source key \`${note.key}\`; ${note.path}; possible destination IDs: ${candidateText}.`,
      "",
    );
  }
  lines.push(
    "Ambiguous or unresolved authored links and attachment occurrences are reviewed separately in the private graph manifest; this list does not authorize graph writes.",
    "",
  );
  lines.push("## Duplicate task identities", "");
  const duplicates = preview.tasks.filter((task) => task.duplicateIdentity);
  if (!duplicates.length)
    lines.push("No duplicate source identities detected.", "");
  for (const task of duplicates)
    lines.push(
      `- [ ] **${task.title}** — duplicate identity \`${task.key}\`; inspect ${task.sourcePath}:${task.line}.`,
      "",
    );
  lines.push("## Sensitive-note holds", "");
  const sensitive = preview.notes.filter((note) => note.sensitiveReview);
  if (!sensitive.length)
    lines.push("No credential-like source paths or titles detected.", "");
  for (const note of sensitive)
    lines.push(
      `- [ ] **${note.title}** — held because its source path or title matches the generic credential-sensitive review policy. Preserve original bytes and any existing native record until explicit owner opt-in. Source key \`${note.key}\`; ${note.path}.`,
      "",
    );
  if (preview.source.snapshotDelta)
    lines.push(
      "## Source delta",
      "",
      `- Added files: ${preview.source.snapshotDelta.addedCount}`,
      `- Removed files: ${preview.source.snapshotDelta.removedCount}`,
      `- Changed files: ${preview.source.snapshotDelta.changedCount}`,
      "",
    );
  return `${lines.join("\n").trim()}\n`;
}

function reconciliationIndex(reconciliation) {
  const entries = Array.isArray(reconciliation?.entries)
    ? reconciliation.entries
    : [];
  const bySource = new Map(
    entries
      .filter((entry) => entry?.sourceKey)
      .map((entry) => [String(entry.sourceKey), entry]),
  );
  const byPathChecksum = new Map();
  for (const entry of entries) {
    if (
      !entry?.sourcePath ||
      !entry?.sourceChecksum ||
      entry.destinationKind !== "note"
    )
      continue;
    const key = `${lower(entry.sourcePath)}\0${String(entry.sourceChecksum).toLowerCase()}`;
    if (!byPathChecksum.has(key)) byPathChecksum.set(key, entry);
  }
  const byName = new Map();
  for (const item of [
    ...(reconciliation?.projects ?? []),
    ...(reconciliation?.tasks ?? []),
    ...(reconciliation?.notes ?? []),
  ]) {
    const name = clean(item?.name ?? item?.title).toLocaleLowerCase("en-US");
    if (name && !byName.has(name)) byName.set(name, item);
  }
  return { bySource, byPathChecksum, byName };
}

/** Attach live IDs and versions without changing the source-derived proposal. */
export function reconcileHqPreview(preview, reconciliation) {
  const index = reconciliationIndex(reconciliation);
  const liveEntries = Array.isArray(reconciliation?.entries)
    ? reconciliation.entries
    : [];
  let reused = 0;
  const validIds = new Set(
    [
      ...(reconciliation?.entries ?? []).map((entry) => entry?.destinationId),
      ...(reconciliation?.projects ?? []).map((item) => item?.id),
      ...(reconciliation?.tasks ?? []).map((item) => item?.id),
      ...(reconciliation?.notes ?? []).map((item) => item?.id),
    ].filter(Boolean),
  );
  const attach = (item, kind) => {
    const exact =
      index.bySource.get(item.key) ??
      (kind === "note"
        ? index.bySource.get(`note:path:${lower(item.path)}:original-note`)
        : null);
    const byPath =
      kind === "note"
        ? index.byPathChecksum.get(
            `${lower(item.path ?? item.sourcePath)}\0${String(item.sha256 ?? "").toLowerCase()}`,
          )
        : null;
    const match = exact ?? byPath;
    const candidates = index.byName.get(
      clean(item.title).toLocaleLowerCase("en-US"),
    );
    if (!match)
      return candidates
        ? {
            ...item,
            reconciliation: {
              status: "review",
              reason: "name-only-candidate",
              candidates: [candidates.id ?? candidates.destinationId].filter(
                Boolean,
              ),
            },
          }
        : { ...item, reconciliation: { status: "new" } };
    const destinationId = match.destinationId ?? match.id ?? null;
    if (!destinationId || !validIds.has(destinationId))
      return {
        ...item,
        reconciliation: {
          status: "review",
          reason: "missing-canonical-destination",
          sourceKey: match.sourceKey ?? null,
        },
      };
    reused += 1;
    const observedVersion = match.observedVersion ?? match.version ?? null;
    return {
      ...item,
      reconciliation: {
        status: "reuse",
        destinationKind: match.destinationKind ?? kind,
        destinationId,
        observedVersion,
        sourceKey: match.sourceKey ?? null,
      },
    };
  };
  const projectItems = preview.projects.map((item) => {
    const contextMatch =
      item.contextPath && item.contextChecksum
        ? liveEntries.find(
            (entry) =>
              entry.destinationKind === "project" &&
              lower(entry.sourcePath) === lower(item.contextPath) &&
              String(entry.sourceChecksum ?? "").toLowerCase() ===
                String(item.contextChecksum).toLowerCase(),
          )
        : null;
    const sourceMatch = item.sourceChecksum
      ? liveEntries.find(
          (entry) =>
            ["quest", "task"].includes(entry.destinationKind) &&
            lower(entry.sourcePath) === lower(item.sourcePath) &&
            String(entry.sourceChecksum ?? "").toLowerCase() ===
              String(item.sourceChecksum).toLowerCase() &&
            entry.occurrenceLocator === `line:${item.line}:0`,
        )
      : null;
    if (contextMatch)
      return {
        ...item,
        existingQuest: sourceMatch
          ? {
              destinationId: sourceMatch.destinationId,
              observedVersion:
                sourceMatch.observedVersion ?? sourceMatch.version ?? null,
              sourceKey: sourceMatch.sourceKey ?? null,
              match: "store-occurrence",
            }
          : null,
        reconciliation: {
          status: "reuse",
          destinationKind: "project",
          destinationId: contextMatch.destinationId,
          observedVersion:
            contextMatch.observedVersion ?? contextMatch.version ?? null,
          sourceKey: contextMatch.sourceKey ?? null,
          match: "context-path-checksum",
        },
      };
    if (sourceMatch)
      return {
        ...item,
        reconciliation: {
          status: "reuse",
          destinationKind: sourceMatch.destinationKind,
          destinationId: sourceMatch.destinationId,
          observedVersion:
            sourceMatch.observedVersion ?? sourceMatch.version ?? null,
          sourceKey: sourceMatch.sourceKey ?? null,
          match: "store-occurrence",
        },
      };
    return attach(item, "project");
  });
  const areas = preview.areas.map((item) => attach(item, "area"));
  const projects = projectItems;
  const tasks = preview.tasks.map((item) => attach(item, "task"));
  const notes = preview.notes.map((item) => attach(item, "note"));
  const reviewSources = Array.isArray(reconciliation?.reviewSources)
    ? reconciliation.reviewSources
    : [];
  const reviewByOccurrence = new Map(
    reviewSources.map((item) => [
      `${lower(item.sourcePath)}\0${String(item.sourceChecksum ?? "").toLowerCase()}\0${item.position}`,
      item,
    ]),
  );
  const reviewRecords = preview.reviews.map((item) => {
    const note = preview.notes.find(
      (candidate) => lower(candidate.path) === lower(item.sourcePath),
    );
    const source = reviewByOccurrence.get(
      `${lower(item.sourcePath)}\0${String(note?.sha256 ?? "").toLowerCase()}\0${item.occurrencePosition ?? item.line}`,
    );
    if (!source)
      return {
        ...item,
        reconciliation: {
          status: "review",
          reason: "missing-review-occurrence",
        },
      };
    return {
      ...item,
      reconciliation: {
        status: source.state === "deleted" ? "preserved-deleted" : "reuse",
        destinationKind: source.destinationKind ?? "review",
        destinationId: source.destinationId ?? source.reviewId ?? null,
        reviewId: source.reviewId ?? null,
        canonicalNoteId: source.canonicalNoteId ?? null,
        observedVersion: source.version ?? null,
        state: source.state ?? "pending",
        occurrenceKey: source.occurrenceKey ?? null,
      },
    };
  });
  const sourceByPath = new Map(
    preview.notes.map((item) => [lower(item.path), item.sha256]),
  );
  const hashDrift = (reconciliation?.entries ?? []).filter(
    (entry) =>
      entry?.destinationKind === "note" &&
      sourceByPath.has(lower(entry.sourcePath)) &&
      String(sourceByPath.get(lower(entry.sourcePath))).toLowerCase() !==
        String(entry.sourceChecksum ?? "").toLowerCase(),
  ).length;
  const liveNotePaths = new Set(
    (reconciliation?.entries ?? [])
      .filter((entry) => entry?.destinationKind === "note" && entry.sourcePath)
      .map((entry) => lower(entry.sourcePath)),
  );
  return {
    ...preview,
    reconciliation: {
      source: "live-read-only-export",
      matched:
        reused +
        projectItems.filter((item) => item.reconciliation?.status === "reuse")
          .length,
      existingQuestReuse: projectItems.filter((item) => item.existingQuest)
        .length,
      entries: liveEntries.length,
      reviewSources: reviewSources.length,
      reviewReused: reviewRecords.filter(
        (item) => item.reconciliation.status === "reuse",
      ).length,
      reviewDeleted: reviewRecords.filter(
        (item) => item.reconciliation.status === "preserved-deleted",
      ).length,
      reviewUnmatched: reviewRecords.filter(
        (item) => item.reconciliation.status === "review",
      ).length,
      sourceFiles: preview.source.fileCount,
      liveNoteEntries: liveNotePaths.size,
      hashDrift,
      sourceOnlyNotes: preview.notes.filter(
        (item) => !liveNotePaths.has(lower(item.path)),
      ).length,
    },
    areas,
    projects,
    tasks,
    reviews: reviewRecords,
    notes,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  const vault = value("--vault");
  const output = value("--private-output") ?? value("--output");
  if (!vault || !output)
    throw new Error(
      "usage: hq-preview.mjs --vault <path> --private-output <path> [--portable-output <path>] [--force]",
    );
  const dryRunFile = value("--dry-run");
  let preview = await buildHqPreview(vault, {
    snapshotRoot: value("--snapshot"),
    dryRun: dryRunFile
      ? JSON.parse(await fs.readFile(dryRunFile, "utf8"))
      : null,
  });
  const reconciliationFile = value("--live-reconciliation");
  if (reconciliationFile)
    preview = reconcileHqPreview(
      preview,
      JSON.parse(await fs.readFile(reconciliationFile, "utf8")),
    );
  if (!args.includes("--force")) {
    for (const filename of [output, value("--portable-output")].filter(
      Boolean,
    )) {
      try {
        await fs.access(filename);
        throw new Error(`output-exists:${filename}`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true });
  await fs.writeFile(output, `${JSON.stringify(preview, null, 2)}\n`, {
    encoding: "utf8",
  });
  const portable = value("--portable-output");
  if (portable) {
    await fs.mkdir(path.dirname(path.resolve(portable)), { recursive: true });
    await fs.writeFile(
      portable,
      `${JSON.stringify(portableHqPreview(preview), null, 2)}\n`,
      { encoding: "utf8" },
    );
  }
  const decisionFile = value("--decision-output");
  if (decisionFile) {
    await fs.mkdir(path.dirname(path.resolve(decisionFile)), {
      recursive: true,
    });
    await fs.writeFile(decisionFile, ownerDecisionMarkdown(preview), {
      encoding: "utf8",
    });
  }
  process.stdout.write(
    `${JSON.stringify({ format: FORMAT, output: path.resolve(output), summary: preview.summary })}\n`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
