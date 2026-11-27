import { HideoutHome } from "../components/hideout-home";
import { getCrew } from "../lib/db/crew";
import { getHideoutView } from "../lib/db/hideout";
import { getWorkspace } from "../lib/db/workspace";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [view, crew, workspace] = await Promise.all([
    getHideoutView().catch(() => null),
    getCrew().catch(() => null),
    getWorkspace().catch(() => null),
  ]);
  return <HideoutHome view={view} crew={crew} workspace={workspace} />;
}
