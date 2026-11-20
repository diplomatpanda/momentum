"use client";

import { HideoutScreen } from "../components/screens";
import { useCamp } from "../components/camp";

export default function HomePage() {
  const { openWorkshop, showRecord } = useCamp();
  return <HideoutScreen onOpenWorkshop={openWorkshop} onRecord={showRecord} />;
}
