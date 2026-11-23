import { SavedLibrary } from "../../components/saved-library";

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string | string[];
    view?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const initialTab =
    params.view === "discover"
      ? "Discover"
      : params.view === "people"
        ? "People"
        : params.status === "archived"
          ? "Archived"
          : "Browse";
  return <SavedLibrary key={initialTab} initialTab={initialTab} />;
}
