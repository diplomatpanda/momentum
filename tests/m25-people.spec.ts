import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      testInfo.project.name !== "desktop",
    "M25 people API tests require one local disposable database run.",
  );
});

function id() {
  return crypto.randomUUID();
}

test("keeps same-name people separate and produces deterministic alias evidence", async ({
  request,
}) => {
  const sharedAlias = `m25 shared ${id()}`;
  const first = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: "Alex Morgan",
      aliases: [sharedAlias, "A. Morgan"],
      notes: "Private first note",
      contactChannels: [{ kind: "email", value: "alex-one@example.test" }],
    },
  });
  const second = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: "Alex Morgan",
      aliases: [sharedAlias],
      notes: "Private second note",
    },
  });
  expect(first.status()).toBe(201);
  expect(second.status()).toBe(201);
  const firstPerson = (await first.json()).person;
  const secondPerson = (await second.json()).person;
  expect(firstPerson.id).not.toBe(secondPerson.id);

  const candidatesResponse = await request.get("/api/people/candidates");
  expect(candidatesResponse.ok()).toBeTruthy();
  const candidates = (await candidatesResponse.json()).candidates as Array<{
    leftPersonId: string;
    rightPersonId: string;
    evidence: Array<{
      normalizedValue: string;
      leftFields: string[];
      rightFields: string[];
    }>;
    status: string;
  }>;
  const candidate = candidates.find(
    (item) =>
      [item.leftPersonId, item.rightPersonId].includes(firstPerson.id) &&
      [item.leftPersonId, item.rightPersonId].includes(secondPerson.id),
  );
  expect(candidate).toBeTruthy();
  expect(
    candidate ? candidate.leftPersonId < candidate.rightPersonId : false,
  ).toBe(true);
  expect(candidate?.evidence).toEqual(
    [...(candidate?.evidence ?? [])].sort((left, right) =>
      left.normalizedValue.localeCompare(right.normalizedValue),
    ),
  );
  expect(
    candidate?.evidence.some((item) => item.normalizedValue === sharedAlias),
  ).toBe(true);
  expect(candidate?.status).toBe("pending");
});

test("keeps Library provenance explicit and protects people from default search", async ({
  request,
}) => {
  const source = await request.post("/api/library", {
    data: { requestId: id(), text: "M25 synthetic source note" },
  });
  expect(source.status()).toBe(201);
  const sourceItem = (await source.json()).item;
  const displayName = `M25 Provenance ${id()}`;
  const created = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName,
      notes: "Explicit private note",
      contactChannels: [{ kind: "email", value: "private@example.test" }],
      provenance: [
        {
          fieldName: "display_name",
          sourceItemId: sourceItem.id,
          sourceItemVersion: sourceItem.version,
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const person = (await created.json()).person;
  expect(person.provenance).toEqual([
    expect.objectContaining({
      fieldName: "display_name",
      sourceItemId: sourceItem.id,
      sourceItemVersion: sourceItem.version,
    }),
  ]);
  expect(person.notes).toBe("Explicit private note");
  expect(person.contactChannels).toEqual([
    { kind: "email", value: "private@example.test" },
  ]);

  const search = await request.get(
    `/api/search?q=${encodeURIComponent(displayName)}`,
  );
  expect(search.ok()).toBeTruthy();
  const body = await search.json();
  expect(JSON.stringify(body)).not.toContain(displayName);
});

test("requires a fresh candidate version and preserves both identity decisions", async ({
  request,
}) => {
  const alias = `M25 stale alias ${id()}`;
  const one = await request.post("/api/people", {
    data: { requestId: id(), displayName: `M25 One ${id()}`, aliases: [alias] },
  });
  const two = await request.post("/api/people", {
    data: { requestId: id(), displayName: `M25 Two ${id()}`, aliases: [alias] },
  });
  const oneId = (await one.json()).person.id;
  const twoId = (await two.json()).person.id;
  const listed = await (await request.get("/api/people/candidates")).json();
  const candidate = listed.candidates.find(
    (item: { leftPersonId: string; rightPersonId: string }) =>
      [item.leftPersonId, item.rightPersonId].includes(oneId) &&
      [item.leftPersonId, item.rightPersonId].includes(twoId),
  );
  expect(candidate).toBeTruthy();
  const decision = await request.patch(
    `/api/people/candidates/${candidate.id}`,
    {
      data: {
        requestId: id(),
        version: candidate.version,
        decision: "keep_separate",
      },
    },
  );
  expect(decision.ok()).toBeTruthy();
  const current = (await decision.json()).candidate;
  expect(current.status).toBe("keep_separate");
  const stale = await request.patch(`/api/people/candidates/${candidate.id}`, {
    data: {
      requestId: id(),
      version: candidate.version,
      decision: "approval_for_later_merge",
    },
  });
  expect(stale.status()).toBe(409);
  const approved = await request.patch(
    `/api/people/candidates/${candidate.id}`,
    {
      data: {
        requestId: id(),
        version: current.version,
        decision: "approval_for_later_merge",
      },
    },
  );
  expect(approved.ok()).toBeTruthy();
  expect((await approved.json()).candidate.status).toBe(
    "approval_for_later_merge",
  );
});
