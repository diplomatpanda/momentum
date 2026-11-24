import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { encodePeopleProfile } from "../scripts/m25-people-profile.mjs";
import {
  readSelectedPeopleGraph,
  readSelectedPeopleProfile,
} from "../scripts/m25-people-profile-read.mjs";

const selectedId = "11111111-1111-4111-8111-111111111111";
const selectedVersionOneId = "22222222-2222-4222-8222-222222222222";
const selectedVersionTwoId = "66666666-6666-4666-8666-666666666666";
const selectedAliasOneId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const selectedAliasTwoId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const privateId = "77777777-7777-4777-8777-777777777777";
const privateVersionId = "88888888-8888-4888-8888-888888888888";
const selectedRequestId = "55555555-5555-4555-8555-555555555555";
const privateRequestId = "99999999-9999-4999-8999-999999999999";
const timestamp = "2026-11-23T12:00:00.000000Z";
const updated = "2026-11-23T12:01:00.000000Z";

function person({
  id,
  requestId,
  displayName,
  organization,
  contactChannels,
  version = 1,
}) {
  return {
    id,
    ownerKey: "local",
    requestId,
    displayName,
    normalizedDisplayName: displayName.toLowerCase(),
    organization,
    contactChannels,
    notes: "Synthetic People read fixture",
    version,
    createdAt: timestamp,
    updatedAt: updated,
  };
}

function history(personRecord, id, version) {
  return {
    id,
    ownerKey: "local",
    personId: personRecord.id,
    version,
    displayName: personRecord.displayName,
    normalizedDisplayName: personRecord.normalizedDisplayName,
    organization: personRecord.organization,
    contactChannels: personRecord.contactChannels,
    notes: personRecord.notes,
    aliases: [],
    recordedAt: version === personRecord.version ? updated : timestamp,
  };
}

async function seedPerson(sql, personRecord, versions) {
  await sql`
    INSERT INTO people
      (id, owner_key, request_id, display_name, normalized_display_name,
       organization, contact_channels, notes, version, created_at, updated_at)
    VALUES
      (${personRecord.id}, 'local', ${personRecord.requestId},
       ${personRecord.displayName}, ${personRecord.normalizedDisplayName},
       ${personRecord.organization}, ${sql.json(personRecord.contactChannels)},
       ${personRecord.notes}, ${personRecord.version},
       ${personRecord.createdAt}::text::timestamptz,
       ${personRecord.updatedAt}::text::timestamptz)
  `;
  for (const version of versions)
    await sql`
      INSERT INTO person_versions
        (id, owner_key, person_id, version, display_name,
         normalized_display_name, organization, contact_channels, notes,
         aliases, recorded_at)
      VALUES
        (${version.id}, 'local', ${version.personId}, ${version.version},
         ${version.displayName}, ${version.normalizedDisplayName},
         ${version.organization}, ${sql.json(version.contactChannels)},
         ${version.notes}, ${sql.json(version.aliases)},
         ${version.recordedAt}::text::timestamptz)
    `;
}

async function seedAlias(sql, alias) {
  await sql`
    INSERT INTO person_aliases
      (id, owner_key, person_id, alias, normalized_alias,
       source_item_id, source_item_version, created_at)
    VALUES
      (${alias.id}, 'local', ${alias.personId}, ${alias.alias},
       ${alias.normalizedAlias}, ${alias.sourceItemId ?? null},
       ${alias.sourceItemVersion ?? null},
       ${alias.createdAt}::text::timestamptz)
  `;
}

test(
  "M25 read projection preserves selected identity history and private-contact choice",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const selected = person({
      id: selectedId,
      requestId: selectedRequestId,
      displayName: "M25 Person A",
      organization: null,
      contactChannels: [],
      version: 2,
    });
    const privatePerson = person({
      id: privateId,
      requestId: privateRequestId,
      displayName: "M25 Person B",
      organization: "Synthetic Org",
      contactChannels: [{ kind: "email", value: "private@example.test" }],
    });
    const selectedVersions = [
      history(selected, selectedVersionOneId, 1),
      history(selected, selectedVersionTwoId, 2),
    ];
    const privateVersion = history(privatePerson, privateVersionId, 1);
    await withDisposableDatabase(
      "momentum_m25_people_read",
      async (database) => {
        await seedPerson(database.sql, selected, selectedVersions);
        await seedPerson(database.sql, privatePerson, [privateVersion]);
        await seedAlias(database.sql, {
          id: selectedAliasTwoId,
          personId: selectedId,
          alias: "Beta Alias",
          normalizedAlias: "beta alias",
          createdAt: "2026-11-23T12:03:00.000000Z",
        });
        await seedAlias(database.sql, {
          id: selectedAliasOneId,
          personId: selectedId,
          alias: "Alpha Alias",
          normalizedAlias: "alpha alias",
          createdAt: "2026-11-23T12:02:00.000000Z",
        });

        const projected = await readSelectedPeopleProfile(
          database.sql,
          [selectedId],
          { includePrivateContacts: false },
        );
        const expected = encodePeopleProfile({
          personIds: [selectedId],
          people: [selected],
          personAliases: [
            {
              id: selectedAliasOneId,
              ownerKey: "local",
              personId: selectedId,
              alias: "Alpha Alias",
              normalizedAlias: "alpha alias",
              sourceItemId: null,
              sourceItemVersion: null,
              sourceChecksumSha256: null,
              sourceChecksumStatus: "unknown",
              createdAt: "2026-11-23T12:02:00.000000Z",
            },
            {
              id: selectedAliasTwoId,
              ownerKey: "local",
              personId: selectedId,
              alias: "Beta Alias",
              normalizedAlias: "beta alias",
              sourceItemId: null,
              sourceItemVersion: null,
              sourceChecksumSha256: null,
              sourceChecksumStatus: "unknown",
              createdAt: "2026-11-23T12:03:00.000000Z",
            },
          ],
          personVersions: selectedVersions,
          sourceTuples: [],
          currentSources: [],
          includePrivateContacts: false,
        });
        assert.deepEqual(projected, expected);
        assert.equal(
          JSON.stringify(projected).includes("private@example.test"),
          false,
        );

        const redacted = await readSelectedPeopleProfile(
          database.sql,
          [privateId],
          { includePrivateContacts: false },
        );
        assert.doesNotMatch(JSON.stringify(redacted), /private@example.test/);
        assert.ok(
          redacted.records
            .filter(
              ({ type }) => type === "person" || type === "person_version",
            )
            .every(({ record }) => record.contactChannels.length === 0),
        );
        const approved = await readSelectedPeopleProfile(
          database.sql,
          [privateId],
          { includePrivateContacts: true },
        );
        assert.equal(
          approved.records[0].record.contactChannels[0].value,
          "private@example.test",
        );
        assert.equal(
          approved.profile.selection.personIds.includes(selectedId),
          false,
        );
      },
    );
  },
);

test(
  "M25 read projection preserves unavailable legacy provenance as unknown",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const selected = person({
      id: selectedId,
      requestId: selectedRequestId,
      displayName: "M25 Person A",
      organization: null,
      contactChannels: [],
    });
    const selectedVersion = history(selected, selectedVersionOneId, 1);
    const sourceItemId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await withDisposableDatabase(
      "momentum_m25_people_source",
      async (database) => {
        await seedPerson(database.sql, selected, [selectedVersion]);
        await database.sql`
        INSERT INTO content_items
          (id, owner_key, request_id, kind, title, body, captured_at, created_at, updated_at)
        VALUES
          (${sourceItemId}, 'local', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
           'Note', 'Synthetic source', 'Synthetic source body', now(), now(), now())
      `;
        await database.sql`
        INSERT INTO person_field_sources
          (id, owner_key, person_id, field_name, field_key, source_item_id,
           source_item_version, source_locator, created_at)
        VALUES
          ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'local', ${selectedId},
           'organization', NULL, ${sourceItemId}, 1, 'line:1', now())
      `;
        const projected = await readSelectedPeopleProfile(database.sql, [
          selectedId,
        ]);
        assert.ok(
          projected.records.some(
            ({ type, id }) => type === "content_item" && id === sourceItemId,
          ),
        );

        const source = projected.records.find(
          ({ type }) => type === "person_field_source",
        );
        assert.equal(source.record.sourceChecksumStatus, "unknown");
        assert.equal(source.record.sourceChecksumSha256, null);
      },
    );
  },
);

test(
  "M25 read projection preserves sourced aliases with an unknown historical checksum",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const selected = person({
      id: selectedId,
      requestId: selectedRequestId,
      displayName: "M25 Person A",
      organization: null,
      contactChannels: [],
    });
    const selectedVersion = history(selected, selectedVersionOneId, 1);
    const sourceItemId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await withDisposableDatabase("m25_alias_source", async (database) => {
      await seedPerson(database.sql, selected, [selectedVersion]);
      await database.sql`
          INSERT INTO content_items
            (id, owner_key, request_id, kind, title, body, captured_at, created_at, updated_at)
          VALUES
            (${sourceItemId}, 'local', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
             'Note', 'Synthetic source', 'Synthetic source body', now(), now(), now())
        `;
      await seedAlias(database.sql, {
        id: selectedAliasOneId,
        personId: selectedId,
        alias: "Sourced Alias",
        normalizedAlias: "sourced alias",
        sourceItemId,
        sourceItemVersion: 1,
        createdAt: timestamp,
      });
      const projected = await readSelectedPeopleProfile(database.sql, [
        selectedId,
      ]);
      const alias = projected.records.find(
        ({ type }) => type === "person_alias",
      ).record;
      assert.equal(alias.sourceItemId, sourceItemId);
      assert.equal(alias.sourceChecksumStatus, "unknown");
      assert.equal(alias.sourceChecksumSha256, null);
    });
  },
);

test(
  "M25 read keeps required quest parents and attachment evidence within selection",
  {
    skip: !process.env.TEST_DATABASE_URL,
  },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m25_linked_read",
      async ({ sql }) => {
        const selected = person({
          id: selectedId,
          requestId: selectedRequestId,
          displayName: "Linked fixture person",
          organization: null,
          contactChannels: [],
        });
        await seedPerson(sql, selected, [
          history(selected, selectedVersionOneId, 1),
        ]);
        const [
          project,
          milestone,
          parent,
          child,
          sibling,
          source,
          unrelated,
          attachment,
        ] = Array.from({ length: 8 }, () => randomUUID());
        const checksum = "1".repeat(64);
        await sql`INSERT INTO projects (id, request_id, name, created_at, updated_at)
      VALUES (${project}, ${randomUUID()}, 'Linked project', now(), now())`;
        await sql`INSERT INTO project_milestones (id, request_id, project_id, title, position)
      VALUES (${milestone}, ${randomUUID()}, ${project}, 'Selected milestone', 0)`;
        await sql`INSERT INTO content_items
      (id, request_id, kind, title, body, captured_at, created_at, updated_at)
      VALUES (${source}, ${randomUUID()}, 'Note', 'Quest source', 'Scoped source', now(), now(), now()),
             (${unrelated}, ${randomUUID()}, 'Note', 'Unrelated source', 'Out of scope', now(), now(), now())`;
        await sql`INSERT INTO quests
      (id, request_id, project_id, title, created_at, updated_at)
      VALUES (${parent}, ${randomUUID()}, ${project}, 'Required parent', now(), now()),
             (${sibling}, ${randomUUID()}, ${project}, 'Unrelated sibling', now(), now())`;
        await sql`INSERT INTO quests
      (id, request_id, project_id, milestone_id, parent_quest_id, source_item_id, title, created_at, updated_at)
      VALUES (${child}, ${randomUUID()}, ${project}, ${milestone}, ${parent}, ${source}, 'Linked quest', now(), now())`;
        await sql`INSERT INTO person_relationships (id, request_id, person_id, quest_id, created_at, updated_at)
      VALUES (${randomUUID()}, ${randomUUID()}, ${selected.id}, ${child}, now(), now())`;
        await sql`INSERT INTO content_asset_blobs (checksum_sha256, byte_size, state)
      VALUES (${checksum}, 16, 'published')`;
        await sql`INSERT INTO content_item_attachments
      (id, content_item_id, source_key, original_reference, detected_media_type, checksum_sha256, byte_size, position)
      VALUES (${attachment}, ${source}, 'source-media', 'source.png', 'image/png', ${checksum}, 16, 0)`;
        const { bundle, assets } = await readSelectedPeopleGraph(sql, [
          selected.id,
        ]);
        const selectedRows = new Set(bundle.records.map(({ id }) => id));
        for (const required of [
          project,
          milestone,
          parent,
          child,
          source,
          attachment,
        ])
          assert.ok(selectedRows.has(required));
        for (const excluded of [sibling, unrelated])
          assert.equal(selectedRows.has(excluded), false);
        assert.deepEqual(assets, [
          {
            checksumSha256: checksum,
            byteSize: 16,
            detectedMediaType: "image/png",
          },
        ]);
      },
    );
  },
);
