// Keep the test import path stable while sharing the exact attestation and
// disposable-destination implementation with the packaged restore CLI.
export {
  createDisposableDatabase,
  createDisposableDestination,
  requireRestoreSandboxCapability,
  revokeRestoreSandboxCapability,
  withDisposableDatabase,
} from "../scripts/m20-disposable-destination.mjs";
