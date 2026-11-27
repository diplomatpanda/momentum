import { HideoutHome } from "../components/hideout-home";
import { listHideoutTaskChoices } from "../lib/db/hideout-work";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const taskChoices = await listHideoutTaskChoices().catch(() => null);
  return <HideoutHome taskChoices={taskChoices} />;
}
