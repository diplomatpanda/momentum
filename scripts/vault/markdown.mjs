/**
 * Small, dependency-free Markdown/Obsidian lexical analyser.
 *
 * This deliberately does not try to evaluate YAML, Dataview, or plugins. It
 * only records stable evidence which the vault inventory can use to group a
 * note. Keep the feature vocabulary closed: consumers may safely persist it
 * without accepting arbitrary strings from note content.
 */

export const FEATURE_NAMES = Object.freeze([
  "frontmatter",
  "aliases",
  "tag",
  "wikilinks",
  "embeds",
  "anchors",
  "block-refs",
  "tasks",
  "task-completed",
  "task-in-progress",
  "task-cancelled",
  "task-scheduled",
  "task-important",
  "task-question",
  "uncompleted",
  "query",
  "tasks-query",
  "attention-source-query",
  "tagged-open-by-description",
  "tag-grouped-open-limit",
  "dataview",
  "dataviewjs",
  "type-task",
  "type-list",
  "type-table",
  "type-query",
  "pending",
  "due",
  "overdue",
  "blocked",
  "status",
  "followup",
  "time",
  "journal",
  "project",
  "plugin",
]);

const FEATURE_SET = new Set(FEATURE_NAMES);
const EMPTY_RESULT = () => ({ features: [], aliases: [], links: [] });

function addUnique(values, value) {
  if (value && !values.includes(value)) values.push(value);
}

function preserveNewlinesAsSpaces(value) {
  return value.replace(/[^\n]/g, " ");
}

/** Remove a quoted YAML scalar's outer quotes and comments. */
function scalar(value) {
  let result = String(value ?? "").trim();
  if (!result) return "";

  if (result.startsWith("#")) return "";
  if (result[0] === "[" && result[result.length - 1] === "]") {
    result = result.slice(1, -1).trim();
  }
  if (
    (result.startsWith('"') && result.endsWith('"')) ||
    (result.startsWith("'") && result.endsWith("'"))
  ) {
    result = result.slice(1, -1);
  }
  // A YAML comment starts at an unquoted #. This is intentionally modest and
  // does not attempt to implement YAML escaping.
  let quoted = false;
  let quote = "";
  for (let index = 0; index < result.length; index += 1) {
    const character = result[index];
    if (
      (character === '"' || character === "'") &&
      (!index || result[index - 1] !== "\\")
    ) {
      if (!quoted) {
        quoted = true;
        quote = character;
      } else if (quote === character) {
        quoted = false;
      }
    }
    if (
      character === "#" &&
      !quoted &&
      (index === 0 || /\s/.test(result[index - 1]))
    ) {
      result = result.slice(0, index).trim();
      break;
    }
  }
  return result.replace(/^['"]|['"]$/g, "").trim();
}

function splitInlineScalars(value) {
  const input = String(value ?? "").trim();
  if (!input) return [];
  const content =
    input.startsWith("[") && input.endsWith("]") ? input.slice(1, -1) : input;
  const values = [];
  let start = 0;
  let quote = "";
  for (let index = 0; index <= content.length; index += 1) {
    const character = content[index];
    if (
      (character === '"' || character === "'") &&
      content[index - 1] !== "\\"
    ) {
      if (!quote) quote = character;
      else if (quote === character) quote = "";
    }
    if ((character === "," && !quote) || index === content.length) {
      const valuePart = scalar(content.slice(start, index));
      if (valuePart) addUnique(values, valuePart);
      start = index + 1;
    }
  }
  return values;
}

function extractFrontmatter(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return {
      body: text,
      found: false,
      aliases: [],
      tags: [],
      types: [],
      statuses: [],
      titles: [],
    };
  }

  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (/^\s*(?:---|\.\.\.)\s*$/.test(lines[index])) {
      end = index;
      break;
    }
  }
  if (end < 0) {
    return {
      body: text,
      found: false,
      aliases: [],
      tags: [],
      types: [],
      statuses: [],
      titles: [],
    };
  }

  const aliases = [];
  const tags = [];
  const types = [];
  const statuses = [];
  const titles = [];
  const frontmatter = lines.slice(1, end);
  for (let index = 0; index < frontmatter.length; index += 1) {
    const match = /^\s*([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(frontmatter[index]);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const target =
      key === "alias" || key === "aliases"
        ? aliases
        : key === "tag" || key === "tags"
          ? tags
          : key === "type" || key === "kind" || key === "note-type"
            ? types
            : key === "status" || key === "state"
              ? statuses
              : key === "title" || key === "name"
                ? titles
                : null;
    if (!target) continue;

    const inline = match[2].trim();
    if (inline) {
      for (const value of splitInlineScalars(inline)) addUnique(target, value);
      continue;
    }

    // YAML list values belong to the immediately preceding key. We only
    // consume list items, so arbitrary nested objects cannot become aliases.
    for (let next = index + 1; next < frontmatter.length; next += 1) {
      const item = /^\s*[-*]\s+(.+?)\s*$/.exec(frontmatter[next]);
      if (item) {
        const value = scalar(item[1]);
        if (value) addUnique(target, value);
        index = next;
      } else if (frontmatter[next].trim()) {
        break;
      }
    }
  }

  // Return only note content to the lexical pass. Frontmatter values are
  // represented explicitly above, avoiding links in metadata being mistaken
  // for note links.
  return {
    body: lines.slice(end + 1).join("\n"),
    found: true,
    aliases,
    tags,
    types,
    statuses,
    titles,
  };
}

function maskInlineCode(text) {
  return text.replace(/(`+)([\s\S]*?)\1/g, (match) =>
    preserveNewlinesAsSpaces(match),
  );
}

function maskComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, (match) => preserveNewlinesAsSpaces(match))
    .replace(/%%[\s\S]*?%%/g, (match) => preserveNewlinesAsSpaces(match));
}

function extractFences(text) {
  const lines = text.split(/\r?\n/);
  const visible = [];
  const fences = [];
  let active = null;

  for (const line of lines) {
    if (!active) {
      const opening = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (opening) {
        active = {
          character: opening[1][0],
          length: opening[1].length,
          info: opening[2].trim().split(/\s+/)[0]?.toLowerCase() ?? "",
          lines: [],
        };
      } else {
        visible.push(line);
      }
      continue;
    }

    const closing = new RegExp(
      `^\\s*${active.character}{${active.length},}\\s*$`,
    ).test(line);
    if (closing) {
      fences.push(active);
      active = null;
    } else {
      active.lines.push(line);
    }
  }
  if (active) fences.push(active);
  return { visible: visible.join("\n"), fences };
}

function normalizeTag(value) {
  return scalar(value).replace(/^#+/, "").trim();
}

function detectQueryFeatures(text, fences) {
  const evidence = [];
  for (const fence of fences) {
    const info = fence.info;
    if (info === "dataviewjs")
      evidence.push({ kind: "dataviewjs", text: fence.lines.join("\n") });
    else if (info === "dataview")
      evidence.push({ kind: "dataview", text: fence.lines.join("\n") });
    else if (info === "tasks")
      evidence.push({ kind: "tasks-query", text: fence.lines.join("\n") });
    else if (info === "query")
      evidence.push({ kind: "query", text: fence.lines.join("\n") });
    else if (info === "button" || info === "templater" || info === "quickadd")
      evidence.push({ kind: "plugin", text: "" });
  }

  const queryLines = text
    .split(/\r?\n/)
    .filter(
      (line) =>
        /^\s*(?:TABLE(?:\s+WITHOUT\s+ID)?|LIST|TASK)\b/i.test(line) ||
        /^\s*(?:FROM|WHERE|SORT|GROUP\s+BY|FLATTEN)\s+.+/i.test(line),
    );
  const literalQuery =
    queryLines.length > 0 ||
    /\b(?:dv|dataview)\.[A-Za-z_$]/i.test(text) ||
    /\b(?:dataview|query)\s*::/i.test(text) ||
    /(^|\s)=[ \t]+(?:this\.|dv\.)/i.test(text);
  if (literalQuery) evidence.push({ kind: "query", text });
  return evidence;
}

function detectTasks(text) {
  const tasks = [];
  const taskPattern =
    /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([^\]\n])\](?:[ \t]+|$).*$/gm;
  let match;
  while ((match = taskPattern.exec(text))) tasks.push(match[1].toLowerCase());
  return tasks;
}

function detectLinks(text, links, mark) {
  const pattern = /!?\[\[([^\]\n]+)\]\]/g;
  let match;
  while ((match = pattern.exec(text))) {
    const raw = match[1].trim();
    if (!raw) continue;
    const embedded = text[match.index] === "!";
    const target = raw.split("|", 1)[0].trim();
    if (!target) continue;
    const hash = target.indexOf("#");
    if (hash >= 0) {
      mark(
        hash + 1 < target.length && target[hash + 1] === "^"
          ? "block-refs"
          : "anchors",
      );
    }
    if (embedded) mark("embeds");
    else {
      addUnique(links, target);
      mark("wikilinks");
    }
  }
  if (/(?:^|\s)\^[-\w]+\s*$/m.test(text)) mark("block-refs");
}

function detectAttention(text, mark) {
  const lower = text.toLowerCase();
  if (/\bpending\b/.test(lower)) mark("pending");
  if (/\bdue\b|due::|duedate|⏰|📅/.test(lower)) mark("due");
  if (/\boverdue\b|due\s*(?:<|before|on)\s*(?:today|now|tomorrow)/.test(lower))
    mark("overdue");
  if (/\bblocked\b|blocker::/.test(lower)) mark("blocked");
  if (/\bstatus\b|status::/.test(lower)) mark("status");
  if (/\bfollow[ -]?up\b|next\s+action\b/.test(lower)) mark("followup");
  if (
    /\b(?:time|date|scheduled|start|end|created|updated)::|\b(?:date|dateformat)\s*\(|\bstarts?\s+(?:before|after)\b|\bsort\s+by\s+(?:created|start|due)\b|\b\d{1,2}:\d{2}\b|🕒|⏰/.test(
      lower,
    )
  )
    mark("time");
  if (
    /\buncompleted\b|\bincomplete\b|!completed\b|completed\s*=\s*false|not\s+done\b|\[\s\]/.test(
      lower,
    )
  )
    mark("uncompleted");
}

function detectTypes(body, metadata, queryEvidence, mark) {
  const types = [...metadata.types].map((value) =>
    value.toLowerCase().replace(/^['"]|['"]$/g, ""),
  );
  if (types.includes("task") || types.includes("tasks")) mark("type-task");
  if (types.includes("list")) mark("type-list");
  if (types.includes("table")) mark("type-table");
  if (
    types.includes("query") ||
    queryEvidence.some(({ kind }) =>
      ["query", "dataview", "dataviewjs"].includes(kind),
    )
  )
    mark("type-query");

  const listItems = body.match(/^\s*(?:[-*+]|\d+[.)])\s+\S+/gm) ?? [];
  const ordinaryListItems = listItems.filter(
    (line) => !/^\s*(?:[-*+]|\d+[.)])\s+\[[^\]]\]/.test(line),
  );
  if (ordinaryListItems.length >= 2) mark("type-list");

  const tableSeparator =
    /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/m.test(body);
  if (tableSeparator) mark("type-table");
}

/**
 * Analyze one note without reading from the vault or invoking any app/plugin.
 * @param {unknown} text
 * @returns {{features: string[], aliases: string[], links: string[]}}
 */
export function analyzeNote(text) {
  if (typeof text !== "string" || !text) return EMPTY_RESULT();

  const metadata = extractFrontmatter(text);
  const fenced = extractFences(metadata.body);
  const visible = maskComments(maskInlineCode(fenced.visible));
  const features = new Set();
  const mark = (feature) => {
    if (FEATURE_SET.has(feature)) features.add(feature);
  };
  const aliases = [];
  const links = [];

  if (metadata.found) mark("frontmatter");
  for (const alias of metadata.aliases) addUnique(aliases, scalar(alias));
  if (aliases.length) mark("aliases");

  const tags = metadata.tags.map(normalizeTag).filter(Boolean);
  for (const tag of tags) {
    if (tag) mark("tag");
  }
  if (/(^|[\s([{:])#[A-Za-z0-9_/-]+/.test(visible)) mark("tag");

  detectLinks(visible, links, mark);
  const queryEvidence = detectQueryFeatures(visible, fenced.fences);
  for (const evidence of queryEvidence) {
    if (evidence.kind === "dataview") {
      mark("query");
      mark("dataview");
    } else if (evidence.kind === "dataviewjs") {
      mark("query");
      mark("dataview");
      mark("dataviewjs");
    } else if (evidence.kind === "query") {
      mark("query");
    } else if (evidence.kind === "tasks-query") {
      mark("query");
      mark("tasks-query");
      // Count the complete filter combination within a single Tasks block.
      const clauses = evidence.text
        .toLowerCase()
        .split(/\r?\n/)
        .map((line) => line.trim());
      const scoped = clauses.some((line) => line.startsWith("path includes "));
      if (scoped && clauses.includes("not done")) {
        if (
          ["is not blocked", "starts before tomorrow", "sort by created"].every(
            (line) => clauses.includes(line),
          )
        ) {
          mark("attention-source-query");
        }
        if (
          clauses.some((line) => line.startsWith("tags include ")) &&
          clauses.includes("sort by description")
        ) {
          mark("tagged-open-by-description");
          if (
            clauses.includes("group by tags") &&
            clauses.some((line) => /^limit \d+/.test(line))
          )
            mark("tag-grouped-open-limit");
        }
      }
    } else if (evidence.kind === "plugin") {
      mark("plugin");
    }
    // Dataview is inert, but its predicates are useful inventory evidence.
    detectAttention(evidence.text, mark);
    if (
      /(^|[\s([{:])#[A-Za-z0-9_/-]+|\b(?:file\.)?tags?\b|tags?\s+(?:include|contain)|contains\s*\([^\n)]*tags?/i.test(
        evidence.text,
      )
    )
      mark("tag");
  }

  const taskStatuses = detectTasks(visible);
  if (taskStatuses.length) {
    mark("tasks");
    mark("status");
    for (const status of taskStatuses) {
      if (["x", "✓", "✔"].includes(status)) mark("task-completed");
      else if (["/", ">"].includes(status)) mark("task-in-progress");
      else if (["-", "~"].includes(status)) mark("task-cancelled");
      else if (status === "<") mark("task-scheduled");
      else if (status === "!") mark("task-important");
      else if (status === "?") mark("task-question");
      else {
        mark("uncompleted");
        mark("pending");
      }
    }
  }

  detectAttention(visible, mark);
  detectTypes(visible, metadata, queryEvidence, mark);

  const metadataText = [
    ...metadata.types,
    ...metadata.statuses,
    ...metadata.tags,
    ...metadata.titles,
  ]
    .join(" ")
    .toLowerCase();
  if (
    /\bjournal\b|daily[- ]note|daily-notes/.test(metadataText) ||
    /\bjournal\s*::|(^|\s)#(?:journal|daily-note)(?:\b|\/)/i.test(visible) ||
    /^\s*#{1,6}\s+(?:journal|daily note)\b/im.test(visible)
  )
    mark("journal");
  if (
    /\bproject\b/.test(metadataText) ||
    /\bproject\s*::|(^|\s)#project(?:s)?(?:\b|\/)/i.test(visible) ||
    /^\s*#{1,6}\s+project\b/im.test(visible)
  )
    mark("project");
  if (
    /<%[*!]?|\{\{[^{}\n]+\}\}|```\s*(?:button|templater|quickadd)\b/i.test(
      visible,
    )
  )
    mark("plugin");
  if (
    queryEvidence.some(({ kind }) =>
      ["dataview", "dataviewjs", "query", "tasks-query", "plugin"].includes(
        kind,
      ),
    )
  )
    mark("plugin");

  return {
    features: FEATURE_NAMES.filter((feature) => features.has(feature)),
    aliases,
    links,
  };
}

export default analyzeNote;
