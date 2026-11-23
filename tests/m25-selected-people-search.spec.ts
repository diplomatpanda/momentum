import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

const endpoint = "/api/search/people";

test("People search returns only explicitly selected local identities and opt-in contacts", async ({
  request,
  baseURL,
}) => {
  const database = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !database ||
      process.env.DATABASE_URL !== database,
    "People search uses a disposable local database.",
  );
  const sql = postgres(database!, { max: 1, prepare: false });
  const selectedId = randomUUID();
  const unselectedId = randomUUID();
  const foreignId = randomUUID();
  const sharedName = `M25 selected fixture ${randomUUID()}`;
  const alias = `Alias-${randomUUID()}`;
  const email = `${randomUUID()}@example.test`;
  const notes = `M25 unsearchable note ${randomUUID()}`;
  const extraStoredField = `M25 unsearchable extra field ${randomUUID()}`;
  const contacts = [{ kind: "email", label: "Fixture channel", value: email }];
  const storedContacts = [{ ...contacts[0], internal: extraStoredField }];
  const personIds = [selectedId, foreignId, randomUUID()];
  try {
    for (const [id, owner] of [
      [selectedId, "local"],
      [unselectedId, "local"],
      [foreignId, "synthetic-other"],
    ]) {
      const contactJson =
        id === unselectedId
          ? sql.json(storedContacts)
          : sql`to_jsonb(${JSON.stringify(storedContacts)}::text)`;
      await sql`
        INSERT INTO people
          (id, owner_key, request_id, display_name, normalized_display_name,
           organization, contact_channels, notes, created_at, updated_at)
        VALUES (${id}, ${owner}, ${randomUUID()}, ${sharedName}, ${sharedName.toLowerCase()},
                'Fixture organization', ${contactJson},
                ${notes}, now(), now())
      `;
      await sql`
        INSERT INTO person_aliases
          (id, owner_key, person_id, alias, normalized_alias, created_at)
        VALUES (${randomUUID()}, ${owner}, ${id}, ${alias}, ${alias.toLowerCase()}, now())
      `;
    }

    for (const query of [sharedName, email, notes]) {
      const defaultSearch = await request.get("/api/search", {
        params: { q: query, type: "all" },
      });
      expect(defaultSearch.status()).toBe(200);
      const defaultResult = await defaultSearch.json();
      expect(defaultResult).not.toHaveProperty("people");
      expect(JSON.stringify(defaultResult)).not.toContain(selectedId);
    }

    const identity = {
      id: selectedId,
      displayName: sharedName,
      organization: "Fixture organization",
    };
    const scoped = await request.post(endpoint, {
      data: { query: alias, personIds, includeContacts: false },
    });
    expect(scoped.status()).toBe(200);
    expect(scoped.headers()["cache-control"]).toContain("no-store");
    expect(await scoped.json()).toEqual({ people: [identity] });

    for (const query of [email, notes, "%", "_"]) {
      const hidden = await request.post(endpoint, {
        data: { query, personIds, includeContacts: false },
      });
      expect(hidden.status()).toBe(200);
      expect(await hidden.json()).toEqual({ people: [] });
    }
    const contactMatch = await request.post(endpoint, {
      data: { query: email, personIds, includeContacts: true },
    });
    expect(contactMatch.status()).toBe(200);
    expect(contactMatch.headers()["cache-control"]).toContain("no-store");
    expect(await contactMatch.json()).toEqual({
      people: [{ ...identity, contactChannels: contacts }],
    });
    const arrayEncoding = await request.post(endpoint, {
      data: { query: email, personIds: [unselectedId], includeContacts: true },
    });
    expect(arrayEncoding.status()).toBe(200);
    expect(await arrayEncoding.json()).toEqual({
      people: [{ ...identity, id: unselectedId, contactChannels: contacts }],
    });
    for (const query of [notes, extraStoredField]) {
      const hidden = await request.post(endpoint, {
        data: { query, personIds, includeContacts: true },
      });
      expect(hidden.status()).toBe(200);
      expect(await hidden.json()).toEqual({ people: [] });
    }
  } finally {
    try {
      await sql`DELETE FROM people WHERE id = ANY(${[selectedId, unselectedId, foreignId]}::uuid[])`;
    } finally {
      await sql.end();
    }
  }
});

test("People search denies malformed or cross-origin requests before lookup", async ({
  request,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the local test server.");
  const id = "c2f9c3c7-f8ab-43e2-b68c-a76843cacffa";
  const valid = { query: "Fixture", personIds: [id], includeContacts: false };
  const badInputs = [
    { ...valid, personIds: [] },
    { ...valid, personIds: [id, id] },
    { ...valid, personIds: [id.toUpperCase()] },
    { ...valid, personIds: Array.from({ length: 13 }, () => randomUUID()) },
    { ...valid, ownerKey: "synthetic-other" },
    { ...valid, query: "a".repeat(201) },
    { ...valid, query: "a\tb" },
    { ...valid, includeContacts: "true" },
  ];
  for (const data of badInputs) {
    const response = await request.post(endpoint, { data });
    expect(response.status()).toBe(400);
    expect(response.headers()["cache-control"]).toContain("no-store");
  }

  const denied = await request.post(endpoint, {
    headers: { Origin: "https://unrelated.example" },
    data: valid,
  });
  expect(denied.status()).toBe(403);
  expect(denied.headers()["cache-control"]).toContain("no-store");

  const wrongType = await request.post(endpoint, {
    headers: { "Content-Type": "text/plain" },
    data: JSON.stringify(valid),
  });
  expect(wrongType.status()).toBe(415);
  expect(wrongType.headers()["cache-control"]).toContain("no-store");

  const oversized = await request.post(endpoint, {
    data: { ...valid, query: "a".repeat(70 * 1024) },
  });
  expect(oversized.status()).toBe(413);
  expect(oversized.headers()["cache-control"]).toContain("no-store");
});
