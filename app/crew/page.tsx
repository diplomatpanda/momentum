"use client";

import { CrewScreen } from "../../components/screens";
import { useCamp } from "../../components/camp";

export default function CrewPage() {
  const { showRecord } = useCamp();
  return (
    <CrewScreen
      disconnected
      onSelectAgent={(agent) => showRecord("agent", agent.id)}
    />
  );
}
