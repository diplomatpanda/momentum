import { OfflineReader } from "../../components/offline-reader";

export const dynamic = "force-static";
export const metadata = { title: "Momentum · Offline copies" };

/**
 * Compatibility boundary for the v1 pinned-reader store.  `/offline` is the
 * full workspace projection; this route intentionally keeps the old reader's
 * refresh/remove/reconnect semantics available while devices upgrade.
 */
export default function OfflineCopiesPage() {
  return <OfflineReader />;
}
