import { readGuideInput } from "../movement-input";
import { movementLiveEnabled, type MovementMode } from "../movement-contract";
import { readLiveMovementInput } from "../movement-live-input";
import { getGuidePreflight, submitGuide } from "./assistant";
import {
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "./http";
import { getLiveMovementPreflight, submitLiveMovement } from "./movement-live";

const headers = { "Cache-Control": "no-store" };

export function movementPost(
  mode: MovementMode,
  action: "preflight" | "submit",
) {
  return async (request: Request) => {
    const denied = rejectCrossOriginWrite(request);
    if (denied) return denied;
    const { payload, tooLarge } = await readBoundedJson(request, 12_288);
    if (tooLarge)
      return Response.json(
        { error: "Movement request is too large." },
        { status: 413, headers },
      );
    try {
      const legacy =
        mode === "guide" &&
        !movementLiveEnabled() &&
        payload !== null &&
        typeof payload === "object" &&
        !("destination" in payload);
      if (legacy) {
        const input = readGuideInput(payload);
        if (action === "preflight")
          return Response.json(
            { preflight: await getGuidePreflight(input) },
            { headers },
          );
        const result = await submitGuide(input);
        return Response.json(result, {
          status: result.created ? 201 : 200,
          headers,
        });
      }
      const input = readLiveMovementInput(mode, payload);
      if (action === "preflight")
        return Response.json(
          { preflight: await getLiveMovementPreflight(mode, input) },
          { headers },
        );
      const result = await submitLiveMovement(mode, input);
      return Response.json(result, {
        status: result.created ? 201 : 200,
        headers,
      });
    } catch (error) {
      return workspaceMutationError(error);
    }
  };
}
