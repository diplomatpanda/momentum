import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { publishVaultArchive } from "../scripts/vault/archive-store.mjs";

export const reviewFixtureProjects = ["desktop", "phone"];

export function reviewFixturePath(project) {
  return `Notes/Ordered Review Fixture ${project}.md`;
}

export function reviewFixtureText(project) {
  return [
    "# Ordered review fixture",
    "",
    `1. [ ] First ${project} review`,
    `2. [x] Finished ${project} review`,
    `3. [ ] [[Unresolved ${project}]]`,
    "",
    "```dataview",
    "- query marker ignored",
    "```",
    "",
  ].join("\n");
}

const hash = (value) => createHash("sha256").update(value).digest("hex");

export async function seedMovementReviewArchive(root) {
  const snapshot = join(root, "movement-review-fixtures");
  await mkdir(join(snapshot, "Notes"), { recursive: true });
  const files = [];
  for (const project of reviewFixtureProjects) {
    const path = reviewFixturePath(project);
    const bytes = Buffer.from(reviewFixtureText(project));
    await writeFile(join(snapshot, path), bytes);
    files.push({ path, size: bytes.length, sha256: hash(bytes) });
  }
  await publishVaultArchive({
    snapshot,
    out: join(root, "vault-source-copy"),
    acquisition: {
      version: 1,
      files,
      fingerprint: hash(JSON.stringify(files)),
    },
    index: {
      version: 1,
      files: files.map(({ path }) => ({
        path,
        family: "notes-linked-references",
      })),
    },
  });
}
