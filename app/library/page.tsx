"use client";

import { LibraryScreen } from "../../components/screens";
import { useCamp } from "../../components/camp";

export default function LibraryPage() {
  const { showRecord, captures } = useCamp();
  return (
    <LibraryScreen
      captures={captures}
      onOpenItem={(item) => showRecord("item", item.id)}
    />
  );
}
