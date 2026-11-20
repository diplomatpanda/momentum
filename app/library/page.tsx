import { SavedLibrary } from "../../components/saved-library";

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const initialTab =
    (await searchParams).status === "archived" ? "Archived" : "Browse";
  return <SavedLibrary key={initialTab} initialTab={initialTab} />;
}
