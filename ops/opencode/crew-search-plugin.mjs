import { tool } from "@opencode-ai/plugin";
import { crewSearchHooks } from "./crew-search.mjs";

export const MomentumCrewSearch = async () => crewSearchHooks(tool.schema);
