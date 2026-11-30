import { permanentRedirect } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Library" };

export default async function VaultFilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await params;
  permanentRedirect("/library");
}
