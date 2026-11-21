import { notFound } from "next/navigation";
import Link from "next/link";
import LibraryItemEditor, {
  type LibraryEditorItem,
} from "../../../components/library-item-editor";
import { getContentItem } from "../../../lib/db/library";
import { isItemId } from "../../../lib/db/http";
import {
  getLibraryDestinations,
  getLibraryProjectOptions,
} from "../../../lib/db/workspace-library";

export const dynamic = "force-dynamic";
export default async function LibraryItemPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let item;
  try {
    item = await getContentItem(id, "all");
  } catch {
    return (
      <section className="library-detail">
        <h1>Library unavailable</h1>
        <p>Reload to try again.</p>
        <Link href="/library">Back to Library</Link>
      </section>
    );
  }
  if (!item) notFound();
  const editorItem: LibraryEditorItem = {
    id: item.id,
    kind: item.kind,
    title: item.title,
    body: item.body,
    originalUrl: item.originalUrl,
    userComment: item.userComment,
    tags:
      "tags" in item && Array.isArray(item.tags)
        ? item.tags.filter((tag): tag is string => typeof tag === "string")
        : [],
    status: item.status === "archived" ? "archived" : "active",
    version: item.version,
  };
  const [destinations, projects] = await Promise.all([
    getLibraryDestinations(id).catch(() => null),
    getLibraryProjectOptions().catch(() => null),
  ]);
  return (
    <LibraryItemEditor
      key={id}
      initialItem={editorItem}
      destinations={projects ? destinations : null}
      projects={projects ?? []}
    />
  );
}
