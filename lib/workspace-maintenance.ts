import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The host holds this marker closed until both the database and assets verify. */
export async function workspaceMaintenanceActive(spoolRoot: string) {
  try {
    const raw = await readFile(
      join(spoolRoot, "state", "restore-state.json"),
      "utf8",
    );
    return JSON.parse(raw)?.status !== "ready";
  } catch (error) {
    // A fresh deployment can accept ordinary work until the host worker first
    // publishes a marker. A corrupt or inaccessible marker fails closed.
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}
