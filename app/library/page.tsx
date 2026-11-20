"use client";

import { LibraryScreen } from "../../components/screens";
import { useCamp } from "../../components/camp";

export default function LibraryPage() {
  const {
    openCapture,
    captures,
    capturesLoading,
    capturesError,
    refreshCaptures,
  } = useCamp();
  return (
    <LibraryScreen
      captures={captures}
      capturesLoading={capturesLoading}
      capturesError={capturesError}
      onRetry={() => void refreshCaptures().catch(() => undefined)}
      realOnly
      onCapture={openCapture}
    />
  );
}
