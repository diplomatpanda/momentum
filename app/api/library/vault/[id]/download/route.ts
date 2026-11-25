import {
  fileStream,
  findVaultFile,
  isOpaqueVaultId,
  loadVaultArchive,
  openVaultArchiveSource,
} from "../../_archive";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let handle;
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
    handle = await openVaultArchiveSource(loaded.root, file);
    const filename =
      file.path
        .split(/[\\/]/)
        .pop()
        ?.replace(/[\r\n"]/g, "_") || "vault-source";
    const asciiFilename =
      filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") ||
      "vault-source";
    const encodedFilename = encodeURIComponent(filename).replace(
      /['()*!]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return new Response(fileStream(handle, file.size), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodedFilename}`,
        "Content-Length": String(file.size),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch {
    if (handle) await handle.close().catch(() => undefined);
    return Response.json(
      { error: "The private vault source copy is unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
