import { SavedLibrary } from "../../../components/saved-library";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Archive" };

export default function ArchivePage() {
  return <SavedLibrary archive />;
}
