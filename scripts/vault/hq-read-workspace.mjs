import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

export async function readHqWorkspace(sql) {
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const entries = await tx`
      SELECT l.source_key AS "sourceKey", l.source_path AS "sourcePath",
        l.source_checksum AS "sourceChecksum", l.occurrence_locator AS "occurrenceLocator",
        l.destination_kind AS "destinationKind", l.destination_id AS "destinationId",
        l.observed_version AS "observedVersion", coalesce(c.version,p.version,t.version) AS version,
        l.status, l.decision
      FROM import_ledger_entries l JOIN import_scope_acceptances a USING(batch_id)
      LEFT JOIN content_items c ON l.destination_kind='note' AND c.id::text=l.destination_id::text
      LEFT JOIN projects p ON l.destination_kind='project' AND p.id::text=l.destination_id::text
      LEFT JOIN quests t ON l.destination_kind='quest' AND t.id::text=l.destination_id::text
      WHERE a.owner_key='local' ORDER BY l.source_key,l.destination_kind,l.destination_id`;
    const projects =
      await tx`SELECT id,name,state,version FROM projects WHERE owner_key='local' ORDER BY id`;
    const tasks =
      await tx`SELECT id,title,project_id AS "projectId",status,version FROM quests WHERE owner_key='local' ORDER BY id`;
    const notes =
      await tx`SELECT id,title,original_url AS url,status,version FROM content_items WHERE owner_key='local' ORDER BY id`;
    const reviewSources = await tx`
      SELECT s.source_path AS "sourcePath", s.source_checksum AS "sourceChecksum",
        r.occurrence_key AS "occurrenceKey", r.position, r.raw_text AS "rawText",
        r.id AS "reviewId", r.content_item_id AS "destinationId", 'review' AS "destinationKind",
        c.version, r.state, r.canonical_source_item_id AS "canonicalNoteId"
      FROM movement_review_items r JOIN movement_review_sources s
        USING(owner_key,source_id,source_checksum,source_version)
      JOIN content_items c ON c.id=r.content_item_id WHERE r.owner_key='local'
      ORDER BY s.source_path,r.position,r.id`;
    return { entries, projects, tasks, notes, reviewSources };
  });
}

async function main() {
  const [flag, filename, ...extra] = process.argv.slice(2);
  if (
    flag !== "--output" ||
    !filename ||
    extra.length ||
    !process.env.DATABASE_URL
  )
    throw new Error(
      "Set DATABASE_URL and pass --output with a new private filename.",
    );
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
  try {
    const data = await readHqWorkspace(sql);
    const output = await open(resolve(filename), "wx", 0o600);
    try {
      await output.writeFile(JSON.stringify(data) + "\n");
    } finally {
      await output.close();
    }
    console.log(
      `Read ${data.entries.length} accepted ledger entries, ${data.projects.length} Projects, ${data.tasks.length} Tasks and ${data.notes.length} Library items.`,
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch((error) => {
    console.error(
      error.code === "EEXIST"
        ? "Choose a new private output filename."
        : "Workspace reconciliation export failed. Check the connection, schema and output directory.",
    );
    process.exitCode = 1;
  });
