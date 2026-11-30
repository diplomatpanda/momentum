import { getDb } from "./client";
import { normalizeTags } from "../tags";

export const MEMORY_RESULT_LIMIT = 25;

export type MemoryFilters = {
  q?: string;
  tag?: string;
  project?: string;
  quest?: string;
  person?: string;
  from?: string;
  to?: string;
};

export type MemoryReason = {
  kind: "project" | "quest" | "person" | "date" | "tag" | "text";
  label: string;
};

export type MemoryResult = {
  id: string;
  version: number;
  title: string;
  body: string;
  userComment: string | null;
  originalUrl: string | null;
  tags: string[];
  capturedAt: string;
  updatedAt: string;
  memoryDate: string | null;
  dateReview: "valid" | "unset" | "invalid-or-multiple";
  matchingPassage: string | null;
  relatedProjects: Array<{ id: string; name: string }>;
  relatedPeople: Array<{ id: string; name: string }>;
  reasons: MemoryReason[];
};

export type MemoryResponse = {
  items: MemoryResult[];
  limited: boolean;
  years: number[];
};

export async function listMemoryTargetChoices() {
  const { sql } = getDb();
  const [projects, quests] = await Promise.all([
    sql<{ id: string; name: string }[]>`
      SELECT id, name FROM projects WHERE owner_key='local'
      ORDER BY lower(name), id
    `,
    sql<{ id: string; title: string; projectName: string | null }[]>`
      SELECT q.id, q.title, p.name AS "projectName"
      FROM quests q
      LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key=q.owner_key
      WHERE q.owner_key='local'
      ORDER BY lower(q.title), q.id
    `,
  ]);
  return { projects: [...projects], quests: [...quests] };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseMemoryDate(value: string | null | undefined) {
  if (!value || !ISO_DATE.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || year > 9999) return null;
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? value
    : null;
}

function literalPattern(term: string) {
  return "%" + term.replace(/[\\%_]/g, (character) => "\\" + character) + "%";
}

function dateReview(dates: string[], rawDateTags: string[]) {
  if (dates.length === 1 && rawDateTags.length === 1)
    return { date: dates[0] ?? null, state: "valid" as const };
  if (rawDateTags.length === 0) return { date: null, state: "unset" as const };
  return { date: null, state: "invalid-or-multiple" as const };
}

function reasonList(
  row: MemoryReasonRow,
  filters: Required<
    Pick<
      MemoryFilters,
      "q" | "tag" | "project" | "quest" | "person" | "from" | "to"
    >
  >,
  memoryDate: string | null,
): MemoryReason[] {
  const reasons: MemoryReason[] = [];
  // Keep this order stable. It is part of the review UI contract and makes
  // the same row explain itself identically across reloads.
  if (filters.project && row.projectMatch)
    reasons.push({ kind: "project", label: "Linked to the selected project" });
  if (filters.quest && row.questMatch)
    reasons.push({ kind: "quest", label: "Linked to the selected quest" });
  if (filters.person && row.personMatch)
    reasons.push({ kind: "person", label: "Linked to the selected person" });
  if ((filters.from || filters.to) && memoryDate) {
    const range = [
      filters.from && `from ${filters.from}`,
      filters.to && `through ${filters.to}`,
    ]
      .filter(Boolean)
      .join(" ");
    reasons.push({ kind: "date", label: `Dated ${memoryDate} (${range})` });
  }
  if (filters.tag && row.tags.includes(filters.tag))
    reasons.push({ kind: "tag", label: `Tagged ${filters.tag}` });
  if (filters.q && row.textMatch)
    reasons.push({ kind: "text", label: `Text matches “${filters.q}”` });
  return reasons;
}

function relatedLinks(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    return typeof row.id === "string" && typeof row.name === "string"
      ? [{ id: row.id, name: row.name }]
      : [];
  });
}

export function matchingMemoryPassage(body: string, query: string) {
  const needle = query.trim();
  if (!needle || body.length <= 360) return null;
  const index = body.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase());
  if (index < 0) return null;
  const start = Math.max(0, index - 150);
  const end = Math.min(body.length, index + needle.length + 210);
  return `${start > 0 ? "…" : ""}${body.slice(start, end)}${end < body.length ? "…" : ""}`;
}

type MemoryRow = {
  id: string;
  version: number;
  title: string;
  body: string;
  user_comment: string | null;
  original_url: string | null;
  tags: string[];
  captured_at: Date;
  updated_at: Date;
  memory_dates: string[];
  memory_date_tags: string[];
  project_match: boolean;
  quest_match: boolean;
  person_match: boolean;
  text_match: boolean;
  project_links: unknown;
  person_links: unknown;
};

type MemoryReasonRow = Pick<MemoryRow, "tags"> & {
  projectMatch: boolean;
  questMatch: boolean;
  personMatch: boolean;
  textMatch: boolean;
};

export async function retrieveMemories(
  input: MemoryFilters = {},
): Promise<MemoryResponse> {
  const filters = {
    q: input.q?.trim() ?? "",
    tag: input.tag?.trim().toLowerCase() ?? "",
    project: input.project?.trim() ?? "",
    quest: input.quest?.trim() ?? "",
    person: input.person?.trim() ?? "",
    from: input.from?.trim() ?? "",
    to: input.to?.trim() ?? "",
  };
  if (
    (filters.from && !parseMemoryDate(filters.from)) ||
    (filters.to && !parseMemoryDate(filters.to))
  )
    throw new Error("Memory date filters must use valid YYYY-MM-DD values.");
  if (filters.from && filters.to && filters.from > filters.to)
    throw new Error("Memory date range is reversed.");
  const query = filters.q;
  const pattern = literalPattern(query);
  const hasDateFilter = Boolean(filters.from || filters.to);
  const projectParam = filters.project || null;
  const questParam = filters.quest || null;
  const personParam = filters.person || null;
  const { sql } = getDb();
  const tagTextMatch = query.includes("\u001f")
    ? sql`EXISTS (SELECT 1 FROM unnest(c.tags) AS search_tag WHERE search_tag ILIKE ${pattern} ESCAPE '\\')`
    : sql`momentum_library_search_tags(c.tags) ILIKE ${pattern} ESCAPE '\\'`;
  const textMatch = sql`(
    c.title ILIKE ${pattern} ESCAPE '\\' OR
    c.body ILIKE ${pattern} ESCAPE '\\' OR
    c.user_comment ILIKE ${pattern} ESCAPE '\\' OR
    c.original_url ILIKE ${pattern} ESCAPE '\\' OR
    ${tagTextMatch}
  )`;
  const validDateTag = sql`
    memory_tag ~ '^memory/date/[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND CASE WHEN pg_input_is_valid(substring(memory_tag, 13), 'date')
      THEN to_char(substring(memory_tag, 13)::date, 'YYYY-MM-DD') = substring(memory_tag, 13)
      ELSE false END
  `;
  const rows = await sql<MemoryRow[]>`
    SELECT c.id, c.version, c.title, c.body, c.user_comment, c.original_url, c.tags,
      c.captured_at, c.updated_at,
      ARRAY(
        SELECT memory_tag
        FROM unnest(c.tags) AS memory_tag
        WHERE memory_tag LIKE 'memory/date/%'
        ORDER BY memory_tag
      ) AS memory_date_tags,
      ARRAY(
        SELECT substring(memory_tag, 13)
        FROM unnest(c.tags) AS memory_tag
        WHERE ${validDateTag}
        ORDER BY substring(memory_tag, 13)
      ) AS memory_dates,
      ${Boolean(filters.project)} AND (
        EXISTS (
          SELECT 1 FROM project_library_items pl
          JOIN projects p ON p.id = pl.project_id AND p.owner_key = 'local'
          WHERE pl.project_id = ${projectParam} AND pl.item_id = c.id
        ) OR EXISTS (
          SELECT 1 FROM quests q
          JOIN projects p ON p.id = q.project_id AND p.owner_key = 'local'
          WHERE q.project_id = ${projectParam} AND q.owner_key = 'local' AND q.source_item_id = c.id
        ) OR EXISTS (
          SELECT 1 FROM quest_library_items ql
          JOIN quests q ON q.id = ql.quest_id AND q.owner_key = 'local'
          JOIN projects p ON p.id = q.project_id AND p.owner_key = 'local'
          WHERE q.project_id = ${projectParam} AND ql.item_id = c.id
        )
      ) AS project_match,
      ${Boolean(filters.quest)} AND (
        EXISTS (
          SELECT 1 FROM quests q
          WHERE q.id = ${questParam} AND q.owner_key = 'local' AND q.source_item_id = c.id
            AND (q.project_id IS NULL OR EXISTS (
              SELECT 1 FROM projects parent_project
              WHERE parent_project.id = q.project_id AND parent_project.owner_key = 'local'
            ))
        ) OR EXISTS (
          SELECT 1 FROM quest_library_items ql
          JOIN quests q ON q.id = ql.quest_id AND q.owner_key = 'local'
          WHERE q.id = ${questParam} AND ql.item_id = c.id
            AND (q.project_id IS NULL OR EXISTS (
              SELECT 1 FROM projects parent_project
              WHERE parent_project.id = q.project_id AND parent_project.owner_key = 'local'
            ))
        )
      ) AS quest_match,
      ${Boolean(filters.person)} AS person_match,
      ${Boolean(query)} AND ${textMatch} AS text_match,
      COALESCE((
        SELECT jsonb_agg(DISTINCT jsonb_build_object('id', p.id, 'name', p.display_name))
        FROM people p
        JOIN person_relationships pr ON pr.person_id=p.id AND pr.owner_key='local'
        WHERE p.owner_key='local' AND pr.library_item_id=c.id AND pr.removed_at IS NULL
      ), '[]'::jsonb) AS person_links,
      COALESCE((
        SELECT jsonb_agg(DISTINCT jsonb_build_object('id', p.id, 'name', p.name))
        FROM projects p
        WHERE p.owner_key='local' AND (
          EXISTS (SELECT 1 FROM project_library_items pl WHERE pl.project_id=p.id AND pl.item_id=c.id)
          OR EXISTS (SELECT 1 FROM quests q WHERE q.owner_key='local' AND q.project_id=p.id AND q.source_item_id=c.id)
          OR EXISTS (SELECT 1 FROM quest_library_items ql JOIN quests q ON q.id=ql.quest_id AND q.owner_key='local' WHERE q.project_id=p.id AND ql.item_id=c.id)
        )
      ), '[]'::jsonb) AS project_links
    FROM content_items c
    WHERE c.owner_key = 'local' AND c.status = 'active' AND c.kind = 'Note'
      AND 'memory' = ANY(c.tags)
      ${query ? sql`AND ${textMatch}` : sql``}
      ${filters.tag ? sql`AND ${filters.tag} = ANY(c.tags)` : sql``}
      ${
        filters.person
          ? sql`AND EXISTS (
        SELECT 1 FROM person_relationships pr
        JOIN people person ON person.id = pr.person_id AND person.owner_key = 'local'
        WHERE pr.owner_key = 'local' AND pr.person_id = ${personParam}
          AND pr.library_item_id = c.id AND pr.removed_at IS NULL
      )`
          : sql``
      }
      ${
        filters.project
          ? sql`AND (
        EXISTS (
          SELECT 1 FROM project_library_items pl
          JOIN projects p ON p.id = pl.project_id AND p.owner_key = 'local'
          WHERE pl.project_id = ${projectParam} AND pl.item_id = c.id
        ) OR EXISTS (
          SELECT 1 FROM quests q
          JOIN projects p ON p.id = q.project_id AND p.owner_key = 'local'
          WHERE q.project_id = ${projectParam} AND q.owner_key = 'local' AND q.source_item_id = c.id
        ) OR EXISTS (
          SELECT 1 FROM quest_library_items ql
          JOIN quests q ON q.id = ql.quest_id AND q.owner_key = 'local'
          JOIN projects p ON p.id = q.project_id AND p.owner_key = 'local'
          WHERE q.project_id = ${projectParam} AND ql.item_id = c.id
        )
      )`
          : sql``
      }
      ${
        filters.quest
          ? sql`AND (
        EXISTS (
          SELECT 1 FROM quests q
          WHERE q.id = ${questParam} AND q.owner_key = 'local' AND q.source_item_id = c.id
            AND (q.project_id IS NULL OR EXISTS (
              SELECT 1 FROM projects parent_project
              WHERE parent_project.id = q.project_id AND parent_project.owner_key = 'local'
            ))
        ) OR EXISTS (
          SELECT 1 FROM quest_library_items ql
          JOIN quests q ON q.id = ql.quest_id AND q.owner_key = 'local'
          WHERE q.id = ${questParam} AND ql.item_id = c.id
            AND (q.project_id IS NULL OR EXISTS (
              SELECT 1 FROM projects parent_project
              WHERE parent_project.id = q.project_id AND parent_project.owner_key = 'local'
            ))
        )
      )`
          : sql``
      }
      ${
        hasDateFilter
          ? sql`AND (
        SELECT count(*) FROM unnest(c.tags) AS raw_memory_tag
        WHERE raw_memory_tag LIKE 'memory/date/%'
      ) = 1
      AND (
        SELECT count(*) FROM unnest(c.tags) AS memory_tag
        WHERE ${validDateTag}
      ) = 1
      AND EXISTS (
        SELECT 1 FROM unnest(c.tags) AS memory_tag
        WHERE ${validDateTag}
          ${filters.from ? sql`AND substring(memory_tag, 13) >= ${filters.from}` : sql``}
          ${filters.to ? sql`AND substring(memory_tag, 13) <= ${filters.to}` : sql``}
      )`
          : sql``
      }
    ORDER BY
      ${query ? sql`CASE WHEN lower(c.title) = lower(${query}) OR coalesce(c.original_url, '') = ${query} THEN 0 WHEN c.title ILIKE ${pattern} ESCAPE '\\' THEN 1 ELSE 2 END,` : sql``}
      c.updated_at DESC, c.id
    LIMIT ${MEMORY_RESULT_LIMIT + 1}`;

  const limited = rows.length > MEMORY_RESULT_LIMIT;
  const yearRows = await sql<{ year: number }[]>`
    SELECT DISTINCT substring(memory_tag, 13, 4)::int AS year
    FROM content_items c, unnest(c.tags) AS memory_tag
    WHERE c.owner_key='local' AND c.status='active' AND c.kind='Note'
      AND 'memory'=ANY(c.tags)
      AND memory_tag ~ '^memory/date/[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND pg_input_is_valid(substring(memory_tag, 13), 'date')
      AND to_char(substring(memory_tag, 13)::date, 'YYYY-MM-DD')=substring(memory_tag, 13)
    ORDER BY year DESC
  `;
  return {
    limited,
    years: yearRows.map((row) => Number(row.year)),
    items: rows.slice(0, MEMORY_RESULT_LIMIT).map((row) => {
      const review = dateReview(
        row.memory_dates ?? [],
        row.memory_date_tags ?? [],
      );
      const mapped = {
        id: String(row.id),
        version: Number(row.version),
        title: String(row.title),
        body: String(row.body),
        userComment: row.user_comment,
        originalUrl: row.original_url,
        tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
        capturedAt: new Date(row.captured_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
        memoryDate: review.date,
        dateReview: review.state,
      };
      return {
        ...mapped,
        matchingPassage: matchingMemoryPassage(mapped.body, filters.q),
        relatedProjects: relatedLinks(row.project_links),
        relatedPeople: relatedLinks(row.person_links),
        reasons: reasonList(
          {
            ...row,
            projectMatch: Boolean(row.project_match),
            questMatch: Boolean(row.quest_match),
            personMatch: Boolean(row.person_match),
            textMatch: Boolean(row.text_match),
          },
          filters,
          review.date,
        ),
      };
    }),
  };
}

export function normalizeMemoryTag(value: string | null) {
  if (!value) return undefined;
  return normalizeTags([value])[0];
}
