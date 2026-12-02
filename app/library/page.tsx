import { redirect } from "next/navigation";
import { SavedLibrary } from "../../components/saved-library";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Library" };

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = new URLSearchParams();
  for (const [key, values] of Object.entries(await searchParams)) {
    for (const value of typeof values === "string"
      ? [values]
      : (values ?? [])) {
      query.append(key, value);
    }
  }

  const view = query.get("view");
  if (!view || !["people", "discover", "notes"].includes(view)) {
    if (query.get("status") === "archived") {
      query.delete("status");
      query.delete("view");
      redirect(query.size ? `/settings/archive?${query}` : "/settings/archive");
    }
    if (view === "review") redirect("/movement/review?from=library");
  }
  return <SavedLibrary />;
}
