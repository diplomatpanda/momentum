import { readVaultSourceQuery } from "../../../../lib/vault-source-query";
import {
  VAULT_PAGE_SIZE,
  loadVaultArchive,
  publicFile,
  readableLibraryIds,
} from "./_archive";

export const dynamic = "force-dynamic";

function unavailable() {
  return Response.json(
    { error: "The private vault source copy is unavailable." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  try {
    const loaded = await loadVaultArchive();
    if (!loaded)
      return Response.json(
        {
          available: false,
          items: [],
          page: 1,
          pageSize: VAULT_PAGE_SIZE,
          hasNext: false,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    const context = readVaultSourceQuery(new URL(request.url).searchParams);
    const { page } = context;
    const query = context.query.toLocaleLowerCase();
    const family = context.family.toLocaleLowerCase();
    const files = loaded.archive.files
      .filter((file) => !family || file.family.toLocaleLowerCase() === family)
      .filter((file) => {
        if (!query) return true;
        return `${file.path} ${file.family} ${file.libraryId ?? ""}`
          .toLocaleLowerCase()
          .includes(query);
      })
      .sort((left, right) => left.path.localeCompare(right.path));
    const start = (page - 1) * VAULT_PAGE_SIZE;
    const pageFiles = files.slice(start, start + VAULT_PAGE_SIZE);
    const readableIds = await readableLibraryIds(
      pageFiles.flatMap((file) => (file.libraryId ? [file.libraryId] : [])),
    );
    const items = pageFiles.map((file) => publicFile(file, readableIds));
    return Response.json(
      {
        available: true,
        items,
        page,
        pageSize: VAULT_PAGE_SIZE,
        hasNext: start + items.length < files.length,
        total: files.length,
        families: [
          ...new Set(loaded.archive.files.map((file) => file.family)),
        ].sort(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return unavailable();
  }
}
