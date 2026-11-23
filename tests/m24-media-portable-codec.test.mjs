import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalJson,
  createSyntheticMediaFixture,
  makeRecords,
  sha256,
  validateCanonicalRows,
} from "../scripts/m20-export.mjs";
import {
  MEDIA_PORTABLE_PROFILE_ID,
  POSTGRESQL_INT32_MAX,
  makeMediaPortableProjection,
  validateMediaPortableProjection,
} from "../scripts/m24-media-portable-profile.mjs";

function versionsFor(fixture) {
  return Object.fromEntries(
    fixture.attachments.map((attachment, index) => [attachment.id, index + 1]),
  );
}

test("M24 media portable profile is deterministic and preserves generic v3", () => {
  const fixture = createSyntheticMediaFixture();
  const options = {
    fixture,
    generatedAt: "2026-11-23T12:00:00.123456Z",
    sourceItemId: fixture.contentItems[0].id,
    attachmentVersions: versionsFor(fixture),
  };
  const first = makeMediaPortableProjection(options);
  const second = makeMediaPortableProjection(options);
  assert.equal(first.manifest.profile.id, MEDIA_PORTABLE_PROFILE_ID);
  assert.deepEqual(first, second);
  assert.equal(first.manifest.attachments[2].version, 3);
  assert.equal(
    first.manifest.attachments[2].sha256,
    first.rows.find(
      (row) =>
        row.type === "attachment" &&
        row.id === first.manifest.attachments[2].id,
    ).record.sha256,
  );
  validateMediaPortableProjection(first);

  const genericRows = makeRecords(fixture, { schemaVersion: 3 });
  assert.equal(
    Object.hasOwn(
      genericRows.find((row) => row.type === "attachment").record,
      "version",
    ),
    false,
  );
  validateCanonicalRows(genericRows, {
    format: "momentum-portable-export",
    schemaVersion: 3,
    owner: "local",
    recordOrder: first.manifest.recordOrder,
    recordCounts: Object.fromEntries(
      first.manifest.recordOrder.map((type) => [
        type,
        genericRows.filter((row) => row.type === type).length,
      ]),
    ),
  });
});

test("M24 media portable profile fails closed on version, source, bytes and order tampering", () => {
  const fixture = createSyntheticMediaFixture();
  const projection = makeMediaPortableProjection({
    fixture,
    generatedAt: "2026-11-23T12:00:00.123456Z",
    sourceItemId: fixture.contentItems[0].id,
    attachmentVersions: versionsFor(fixture),
  });

  const badVersion = JSON.parse(JSON.stringify(projection));
  badVersion.rows.find((row) => row.type === "attachment").record.version = 0;
  assert.throws(
    () => validateMediaPortableProjection(badVersion),
    /checksum|int32/i,
  );

  const badSource = JSON.parse(JSON.stringify(projection));
  badSource.rows.find(
    (row) => row.type === "attachment",
  ).record.sourceRefs[0].id = "00000000-0000-4000-8000-000000000099";
  assert.throws(
    () => validateMediaPortableProjection(badSource),
    /checksum|source/i,
  );

  const badOrder = JSON.parse(JSON.stringify(projection));
  badOrder.rows.reverse();
  assert.throws(() => validateMediaPortableProjection(badOrder), /order/i);

  const badCounts = JSON.parse(JSON.stringify(projection));
  badCounts.manifest.recordCounts.attachment -= 1;
  assert.throws(() => validateMediaPortableProjection(badCounts), /counts/i);

  const badRecordFile = JSON.parse(JSON.stringify(projection));
  badRecordFile.manifest.recordFile = "other.jsonl";
  assert.throws(
    () => validateMediaPortableProjection(badRecordFile),
    /record file/i,
  );

  const unrelated = makeRecords(fixture, { schemaVersion: 3 }).find(
    (row) => row.type === "project",
  );
  const badClosure = JSON.parse(JSON.stringify(projection));
  badClosure.rows.push(unrelated);
  badClosure.manifest.recordCounts.project = 1;
  badClosure.recordsSha256 = sha256(
    `${badClosure.rows.map((row) => canonicalJson(row)).join("\n")}\n`,
  );
  badClosure.manifest.recordsSha256 = badClosure.recordsSha256;
  assert.throws(
    () => validateMediaPortableProjection(badClosure),
    /unsupported record kind/i,
  );

  const badBytes = {
    ...fixture,
    attachments: fixture.attachments.map((attachment, index) =>
      index === 0
        ? { ...attachment, bytes: Buffer.from("tampered") }
        : attachment,
    ),
  };
  assert.throws(
    () =>
      makeMediaPortableProjection({
        fixture: badBytes,
        generatedAt: "2026-11-23T12:00:00.123456Z",
        sourceItemId: fixture.contentItems[0].id,
        attachmentVersions: versionsFor(fixture),
      }),
    /bytes do not match metadata/i,
  );

  assert.throws(
    () =>
      makeMediaPortableProjection({
        fixture,
        generatedAt: "2026-11-23T12:00:00.123456Z",
        sourceItemId: fixture.contentItems[0].id,
        attachmentVersions: {
          ...versionsFor(fixture),
          [fixture.attachments[0].id]: POSTGRESQL_INT32_MAX + 1,
        },
      }),
    /positive PostgreSQL int32/i,
  );

  assert.equal(typeof canonicalJson(projection.manifest), "string");
});
