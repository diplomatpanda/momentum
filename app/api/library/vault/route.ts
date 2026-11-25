import { VAULT_PAGE_SIZE, loadVaultArchive, publicFile } from "./_archive";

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
    const params = new URL(request.url).searchParams;
    const query = (params.get("q") ?? "")
      .trim()
      .slice(0, 200)
      .toLocaleLowerCase();
    const family = (params.get("family") ?? "")
      .trim()
      .slice(0, 64)
      .toLocaleLowerCase();
    const rawPage = Number(params.get("page") ?? "1");
    const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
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
    const items = files.slice(start, start + VAULT_PAGE_SIZE).map(publicFile);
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
