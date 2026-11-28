import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";

const SHA256 = /^[0-9a-f]{64}$/iu;

export class VerifiedSourceError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "VerifiedSourceError";
    this.code = code;
  }
}

const fail = (code, message = code) => {
  throw new VerifiedSourceError(code, message);
};

function checkedRelativePath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\\") ||
    value.includes("\0") ||
    path.posix.isAbsolute(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    fail("invalid-source-path");
  return value;
}

export async function assertNoSymlinkAncestors(
  root,
  target,
  code = "source-path-symlink",
) {
  const absoluteRoot = path.resolve(root);
  const absoluteTarget = path.resolve(target);
  const relative = path.relative(absoluteRoot, absoluteTarget);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    fail("source-path-escape");
  const rootStat = await fs.lstat(absoluteRoot).catch(() => null);
  if (rootStat?.isSymbolicLink()) fail(code);
  let current = absoluteRoot;
  for (const part of relative.split(path.sep).filter(Boolean).slice(0, -1)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch(() => null);
    if (stat?.isSymbolicLink()) fail(code);
  }
}

/** Read a source file only after verifying confinement, identity and bytes. */
export async function readVerifiedSource(
  snapshot,
  { sourcePath, sourceChecksum },
) {
  if (!snapshot) return null;
  if (!SHA256.test(sourceChecksum ?? "")) fail("invalid-source-checksum");
  const root = path.resolve(snapshot);
  const filename = path.resolve(root, checkedRelativePath(sourcePath));
  const relative = path.relative(root, filename);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    fail("source-path-escape");
  await assertNoSymlinkAncestors(root, filename);
  const stat = await fs.lstat(filename).catch(() => null);
  if (
    !stat?.isFile() ||
    stat.isSymbolicLink() ||
    (stat.nlink != null && stat.nlink !== 1)
  )
    fail("source-file-boundary");
  const handle = await fs.open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs ||
      (after.nlink != null && stat.nlink != null && after.nlink !== stat.nlink)
    )
      fail("source-changed-during-read");
    if (
      createHash("sha256").update(bytes).digest("hex") !==
      sourceChecksum.toLowerCase()
    )
      fail("source-checksum-mismatch");
    return bytes;
  } finally {
    await handle.close();
  }
}
