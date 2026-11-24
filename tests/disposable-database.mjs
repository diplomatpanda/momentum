// Tests use the same attested disposable destination capability as the
// selected recovery implementation. Keeping this as a stable test import
// avoids a second, incompatible WeakMap of restore capabilities.
export {
  createDisposableDatabase,
  createDisposableDestination,
  withDisposableDatabase,
  requireRestoreSandboxCapability,
  revokeRestoreSandboxCapability,
} from "../scripts/m20-disposable-destination.mjs";
