import {
  findVaultFile,
  isOpaqueVaultId,
  loadVaultArchive,
  publicFile,
  readableLibraryIds,
  readTextPreview,
} from "../_archive";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    if (!isOpaqueVaultId(id))
      return Response.json(
        { error: "Vault source not found." },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    const loaded = await loadVaultArchive();
    const file = loaded && findVaultFile(loaded.archive.files, id);
    if (!loaded || !file)
      return Response.json(
        { error: "Vault source not found." },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    const readableIds = await readableLibraryIds(
      file.libraryId ? [file.libraryId] : [],
    );
    const preview = await readTextPreview(loaded.root, file);
    return Response.json(
      {
        item: {
          ...publicFile(file, readableIds),
          preview: preview ? { kind: "text", ...preview } : null,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "The private vault source copy is unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
