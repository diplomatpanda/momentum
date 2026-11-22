export function isLocalTestTarget(baseURL: string | undefined) {
  return (
    baseURL !== undefined &&
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname)
  );
}
