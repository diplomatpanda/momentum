import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { notFound } from "next/navigation";
import { getContentItem } from "../../../lib/db/library";
import { isItemId } from "../../../lib/db/http";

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
    item = await getContentItem(id);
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
  return (
    <article className="library-detail">
      <Link className="detail-link" href="/library">
        <ArrowLeft size={16} aria-hidden="true" /> Back to Library
      </Link>
      <p className="eyebrow">Library</p>
      <h1>Saved {item.kind.toLowerCase()}</h1>
      <pre className="capture-raw">{item.body}</pre>
      {item.originalUrl && (
        <p>
          <a
            className="detail-link"
            href={item.originalUrl}
            rel="noreferrer"
            target="_blank"
          >
            Open original URL <ExternalLink size={15} aria-hidden="true" />
          </a>
        </p>
      )}
      {item.userComment && (
        <>
          <h2>Context</h2>
          <p className="capture-context">{item.userComment}</p>
        </>
      )}
    </article>
  );
}
