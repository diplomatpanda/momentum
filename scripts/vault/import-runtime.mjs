import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export function importProofs() {
  return {
    ...require("../../worker-dist/lib/db/m26-import.js"),
    ...require("../../worker-dist/lib/m26-synthetic-import.js"),
  };
}

export function importAssets() {
  return require("../../worker-dist/lib/asset-storage.js");
}

export function importProjectEvents() {
  return require("../../worker-dist/lib/db/project-events.js");
}
