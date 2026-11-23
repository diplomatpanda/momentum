// Fixture-only restore capability. The private registry prevents callers from
// replacing the factory-issued transaction boundary with a lookalike object.
const capabilities = new WeakMap();

export function createRestoreSandboxCapability({ name, nonce, begin }) {
  if (
    typeof name !== "string" ||
    typeof nonce !== "string" ||
    typeof begin !== "function"
  )
    throw new TypeError("invalid disposable restore capability");
  const capability = Object.freeze({ name, nonce, begin });
  capabilities.set(capability, capability);
  return capability;
}

export function requireRestoreSandboxCapability(value) {
  const capability = capabilities.get(value);
  if (!capability)
    throw new Error("restore requires a factory-issued disposable sandbox");
  return capability;
}
