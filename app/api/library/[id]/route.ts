import {
  isItemId,
  libraryUnavailable,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import { archiveContentItem, getContentItem } from "../../../../lib/db/library";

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
    const item = await getContentItem(id);
    return item
      ? Response.json({ item })
      : Response.json({ error: "Library item not found" }, { status: 404 });
  } catch {
    return libraryUnavailable();
  }
}

export async function DELETE(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const id = (await context.params).id;
    if (!isItemId(id))
      return Response.json(
        { error: "Library item not found" },
        { status: 404 },
      );
    const item = await archiveContentItem(id);
    return item
      ? Response.json({ item })
      : Response.json({ error: "Library item not found" }, { status: 404 });
  } catch {
    return libraryUnavailable();
  }
}
