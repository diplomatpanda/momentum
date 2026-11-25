import { readExactReviewSource } from "../../_source";
import { readBoundedJson } from "../../../../../../lib/db/http";

const isOpaqueVaultId = (value: string) =>
  value !== "." && value !== ".." && /^[A-Za-z0-9._~-]{1,200}$/.test(value);

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("sourceId") ?? "";
  if (!isOpaqueVaultId(id))
    return Response.json(
      { error: "Provide an opaque source ID." },
      { status: 400 },
    );
  const source = await readExactReviewSource(id);
  if (!source)
    return Response.json(
      { error: "Review source not found." },
      { status: 404 },
    );
  return Response.json(
    {
      source: {
        id: source.file.id,
        path: source.file.path,
        name: source.file.path.split(/[\\/]/).pop(),
        checksum: source.file.sha256,
        version: 1,
      },
      entries: source.parsed.entries,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  const { payload } = await readBoundedJson(request, 16 * 1024);
  const id =
    payload &&
    typeof payload === "object" &&
    typeof (payload as Record<string, unknown>).sourceId === "string"
      ? String((payload as Record<string, unknown>).sourceId)
      : "";
  if (!isOpaqueVaultId(id))
    return Response.json(
      { error: "Provide an opaque source ID." },
      { status: 400 },
    );
  const source = await readExactReviewSource(id);
  if (!source)
    return Response.json(
      { error: "Review source not found." },
      { status: 404 },
    );
  return Response.json({
    source: {
      id: source.file.id,
      path: source.file.path,
      name: source.file.path.split(/[\\/]/).pop(),
      checksum: source.file.sha256,
      version: 1,
    },
    entries: source.parsed.entries,
    readOnly: true,
  });
}
