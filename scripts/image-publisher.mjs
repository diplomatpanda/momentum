import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { publishManagedImage } =
  await import("../worker-dist/lib/image-storage.js");
const { assetMaxBytes } = await import("../worker-dist/lib/asset-storage.js");

function fail(message) {
  console.error(JSON.stringify({ error: message }));
  process.exitCode = 2;
}

function option(name, argv) {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--"))
    throw new Error(`${name} requires a value`);
  return value;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const argv = process.argv.slice(2);
    if (
      argv.some(
        (value) =>
          value.startsWith("--") &&
          !["--input", "--checksum", "--media-type"].includes(value),
      )
    )
      throw new Error("only --input, --checksum and --media-type are accepted");
    const input = option("--input", argv);
    if (!input) throw new Error("--input is required");
    const source = resolve(input);
    const entry = await lstat(source);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1)
      throw new Error(
        "input must be a private regular file without hard links",
      );
    if (entry.size > assetMaxBytes())
      throw new Error("input exceeds asset byte limit");
    const bytes = await readFile(source);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const expected = option("--checksum", argv);
    if (expected && expected !== checksum)
      throw new Error("input checksum mismatch");
    const result = await publishManagedImage(bytes, {
      originalChecksumSha256: checksum,
      originalMediaType: option("--media-type", argv),
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    fail(error instanceof Error ? error.message : "image publication failed");
  }
}
