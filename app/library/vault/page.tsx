import { permanentRedirect } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Library" };

export default function VaultLibraryPage() {
  permanentRedirect("/library");
}
