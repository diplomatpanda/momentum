import { getContentItem } from "../../../../../lib/db/library";
import {
  libraryUnavailable,
  isItemId,
  rejectCrossOriginWrite,
} from "../../../../../lib/db/http";
import {
  beginLibraryPreview,
  getLibraryPreview,
  removeLibraryPreview,
  saveLibraryPreview,
} from "../../../../../lib/db/previews";
import { fetchPreview } from "../../../../../lib/preview";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(_: Request, context: Context) {
  try {
    const id = (await context.params).id;
    if (!isItemId(id))
      return Response.json(
        { error: "Library item not found" },
        { status: 404 },
      );
    return Response.json(
      { preview: await getLibraryPreview(id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}

export async function POST(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const id = (await context.params).id;
  if (!isItemId(id))
    return Response.json({ error: "Library item not found" }, { status: 404 });
  try {
    const item = await getContentItem(id, "all");
    if (!item)
      return Response.json(
        { error: "Library item not found" },
        { status: 404 },
      );
    if (item.status !== "active")
      return Response.json(
        { error: "Restore this item before refreshing its preview." },
        { status: 409 },
      );
    if (item.kind !== "Link" || !item.originalUrl)
      return Response.json(
        { error: "Only saved links can have a source preview." },
        { status: 400 },
      );
    const requestId = crypto.randomUUID();
    if (!(await beginLibraryPreview(id, item.originalUrl, requestId)))
      return Response.json(
        { error: "The saved item changed." },
        { status: 409 },
      );
    const result = await fetchPreview(item.originalUrl, request.signal);
    const preview = await saveLibraryPreview(
      id,
      item.originalUrl,
      requestId,
      result,
    );
    if (!preview)
      return Response.json(
        { error: "This preview request was replaced." },
        { status: 409 },
      );
    return Response.json(
      {
        preview,
        ...(result.ok ? {} : { error: result.message, code: result.code }),
      },
      { status: result.ok ? 200 : 422 },
    );
  } catch {
    return libraryUnavailable();
  }
}

export async function DELETE(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Library item not found." }, { status: 404 });
  try {
    await removeLibraryPreview(id);
    return Response.json({ preview: null });
  } catch {
    return libraryUnavailable();
  }
}
