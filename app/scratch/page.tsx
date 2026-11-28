import Link from "next/link";
import { listScratchItems } from "../../lib/db/library";
import styles from "./scratch.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Scratch" };

export default async function ScratchPage() {
  let items;
  try {
    items = await listScratchItems();
  } catch {
    return <p role="status">Scratch is unavailable. Reload to try again.</p>;
  }

  return (
    <section className={styles.scratch} aria-label="Scratch items">
      {items.length ? (
        <ul className={styles.list} role="list">
          {items.map((item) => (
            <li key={item.id} id={`scratch-${item.id}`} className={styles.item}>
              <Link href={`/library/${item.id}`}>{item.title}</Link>
              {item.context && <p>{item.context}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p>No items yet. Choose Scratch in Quick Capture to add one.</p>
      )}
    </section>
  );
}
