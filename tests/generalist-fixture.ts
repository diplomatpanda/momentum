import { OPENCODE_GO_HARNESS, OPENCODE_GO_MODEL } from "../lib/harness";

export const verifiedGeneralistHarness = {
  ...OPENCODE_GO_HARNESS,
  available: true,
  model: OPENCODE_GO_MODEL,
  version: "1.19.3",
  generalist: {
    id: "generalist",
    model: OPENCODE_GO_MODEL,
    version: "1.19.3",
    fingerprint: "a".repeat(64),
  },
};
