import { HideoutHome } from "../components/hideout-home";
import { getHideoutView } from "../lib/db/hideout";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const view = await getHideoutView().catch(() => null);
  return <HideoutHome view={view} />;
}
