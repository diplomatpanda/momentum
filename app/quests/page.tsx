import { redirect } from "next/navigation";

export default async function LegacyQuestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (params.view === "weekly") redirect("/#weekly-shortlist");
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === "view") continue;
    if (Array.isArray(value)) value.forEach((item) => next.append(key, item));
    else if (value !== undefined) next.set(key, value);
  }
  redirect(next.size ? `/tasks?${next}` : "/tasks");
}
