import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  publishVaultArchive,
  verifyVaultArchive,
  restoreVaultArchive,
} from "./archive-store.mjs";

function parse(argv) {
  const command = argv.shift();
  if (!["publish", "verify", "restore"].includes(command))
    throw new Error("invalid archive command");
  const values = {};
  while (argv.length) {
    const key = argv.shift();
    const option = {
      "--snapshot": "snapshot",
      "--acquisition": "acquisition",
      "--index": "index",
      "--out": "out",
      "--archive": "archive",
    }[key];
    if (!option || values[option] !== undefined)
      throw new Error("invalid archive arguments");
    const value = argv.shift();
    if (!value || value.startsWith("--"))
      throw new Error("missing archive argument");
    values[option] = value;
  }
  if (
    command === "publish" &&
    (!values.snapshot || !values.acquisition || !values.index || !values.out)
  )
    throw new Error("publish requires snapshot, acquisition, index and out");
  if (
    command === "verify" &&
    (!values.archive || Object.keys(values).length !== 1)
  )
    throw new Error("verify requires archive");
  if (
    command === "restore" &&
    (!values.archive ||
      !values.out ||
      values.snapshot ||
      values.acquisition ||
      values.index)
  )
    throw new Error("restore requires archive and out");
  return { command, values };
}

async function main(argv) {
  const { command, values } = parse(argv);
  if (command === "publish") return publishVaultArchive(values);
  if (command === "verify") return verifyVaultArchive(values.archive);
  return restoreVaultArchive({
    archive: values.archive,
    out: values.out,
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2))
    .then((summary) => console.log(JSON.stringify(summary)))
    .catch(() => {
      console.error(JSON.stringify({ error: "vault_archive_failed" }));
      process.exitCode = 1;
    });
}

export { main as runVaultArchiveCli };
