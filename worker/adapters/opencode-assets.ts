import {
  CREW_LIBRARY_SEARCH,
  crewTextInstructions,
  type CrewAssetSnapshot,
} from "../../lib/crew-assignment";
import { HarnessFailure } from "./contract";

export function openCodeToolModeEnabled(hosted: boolean) {
  return !hosted || process.env.MOMENTUM_ENABLE_OPENCODE_GO_TOOLS === "1";
}

export function reviewedOpenCodeAssetInstructions(
  assets: CrewAssetSnapshot[] = [],
) {
  if (
    assets.some(
      ({ kind, runtimeKey }) =>
        runtimeKey && (kind !== "tool" || runtimeKey !== CREW_LIBRARY_SEARCH),
    )
  ) {
    throw new HarnessFailure(
      "blocked",
      "The selected OpenCode asset is not available.",
    );
  }
  return crewTextInstructions(assets);
}
