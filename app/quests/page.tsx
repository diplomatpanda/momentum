"use client";

import { QuestsScreen } from "../../components/screens";
import { useCamp } from "../../components/camp";

export default function QuestsPage() {
  const { showRecord } = useCamp();
  return (
    <QuestsScreen onOpenQuest={(quest) => showRecord("quest", quest.id)} />
  );
}
