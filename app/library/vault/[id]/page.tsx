import { VaultFileDetail } from "../../../../components/vault-library";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Obsidian original" };

export default async function VaultFilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <VaultFileDetail id={id} />;
}
