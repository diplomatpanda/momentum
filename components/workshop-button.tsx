"use client";

import { useCamp } from "./camp";

export function WorkshopButton({
  agentId,
  agentName,
}: {
  agentId: string;
  agentName: string;
}) {
  const { openCompanionWorkshop } = useCamp();
  return (
    <button
      type="button"
      className="secondary-button"
      onClick={() => openCompanionWorkshop(agentId, agentName)}
    >
      Workshop
    </button>
  );
}
