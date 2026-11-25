import { SavedLibrary } from "../../components/saved-library";

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string | string[];
    view?: string | string[];
    person?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const person = Array.isArray(params.person)
    ? params.person[0]
    : params.person;
  const initialTab =
    params.view === "discover"
      ? "Discover"
      : params.view === "people"
        ? "People"
        : params.status === "archived"
          ? "Archived"
          : params.view === "review"
            ? "Review"
            : "Browse";
  return (
    <SavedLibrary
      key={`${initialTab}:${person ?? ""}`}
      initialTab={initialTab}
      initialPersonId={initialTab === "People" ? person : undefined}
    />
  );
}
