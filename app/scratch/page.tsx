import { listScratchItems } from "../../lib/db/library";
import { ScratchItems } from "./scratch-items";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Scratch" };

export default async function ScratchPage() {
  let items;
  try {
    items = await listScratchItems();
  } catch {
    return <p role="status">Scratch is unavailable. Reload to try again.</p>;
  }

  return <ScratchItems items={items} />;
}
