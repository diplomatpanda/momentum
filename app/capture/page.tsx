import { redirect } from "next/navigation";

export default async function CapturePage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string | string[] }>;
}) {
  const { type } = await searchParams;
  redirect(type === "task" || type === "review" ? `/?capture=${type}` : "/");
}
