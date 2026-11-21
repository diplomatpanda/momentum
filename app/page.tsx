import { HideoutHome } from "../components/hideout-home";
import { getCrew } from "../lib/db/crew";
import { getHideoutView } from "../lib/db/hideout";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [view, crew] = await Promise.all([
    getHideoutView().catch(() => null),
    getCrew().catch(() => null),
  ]);
  return <HideoutHome view={view} crew={crew} />;
}
