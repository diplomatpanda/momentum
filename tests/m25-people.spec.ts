import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }, testInfo) => {
  const nativeEditorJourney = testInfo.title.includes("native People editor");
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL ||
      (!nativeEditorJourney && testInfo.project.name !== "desktop"),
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

test("replaces aliases and retires obsolete pending evidence", async ({
  request,
}) => {
  const alias = `M25 replace alias ${id()}`;
  const one = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 Replace One ${id()}`,
      aliases: [alias, "old alias"],
    },
  });
  const two = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 Replace Two ${id()}`,
      aliases: [alias],
    },
  });
  const onePerson = (await one.json()).person;
  const twoPerson = (await two.json()).person;
  const before = await (await request.get("/api/people/candidates")).json();
  expect(
    before.candidates.some(
      (candidate: { leftPersonId: string; rightPersonId: string }) =>
        [candidate.leftPersonId, candidate.rightPersonId].includes(
          onePerson.id,
        ) &&
        [candidate.leftPersonId, candidate.rightPersonId].includes(
          twoPerson.id,
        ),
    ),
  ).toBe(true);

  const updated = await request.patch(`/api/people/${onePerson.id}`, {
    data: { version: onePerson.version, aliases: [] },
  });
  expect(updated.ok()).toBeTruthy();
  expect((await updated.json()).person.aliases).toEqual([]);
  const after = await (await request.get("/api/people/candidates")).json();
  expect(
    after.candidates.some(
      (candidate: { leftPersonId: string; rightPersonId: string }) =>
        [candidate.leftPersonId, candidate.rightPersonId].includes(
          onePerson.id,
        ) &&
        [candidate.leftPersonId, candidate.rightPersonId].includes(
          twoPerson.id,
        ),
    ),
  ).toBe(false);
});

test("validates provenance versions and rejects altered request replays", async ({
  request,
}) => {
  const source = await request.post("/api/library", {
    data: { requestId: id(), text: `M25 provenance ${id()}` },
  });
  const sourceItem = (await source.json()).item;
  const requestId = id();
  const invalidVersion = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 Invalid Provenance ${id()}`,
      provenance: [
        {
          fieldName: "display_name",
          sourceItemId: sourceItem.id,
          sourceItemVersion: sourceItem.version + 1,
        },
      ],
    },
  });
  expect(invalidVersion.status()).toBe(400);

  const created = await request.post("/api/people", {
    data: {
      requestId,
      displayName: `M25 Replay ${id()}`,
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
  const altered = await request.post("/api/people", {
    data: {
      requestId,
      displayName: `M25 Replay altered ${id()}`,
      provenance: [
        {
          fieldName: "display_name",
          sourceItemId: sourceItem.id,
          sourceItemVersion: sourceItem.version,
        },
      ],
    },
  });
  expect(altered.status()).toBe(409);
});

test("keeps decided identity history when its evidence becomes obsolete", async ({
  request,
}) => {
  const alias = `M25 decided obsolete ${id()}`;
  const first = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 History One ${id()}`,
      aliases: [alias],
    },
  });
  const second = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 History Two ${id()}`,
      aliases: [alias],
    },
  });
  const firstPerson = (await first.json()).person;
  const secondPerson = (await second.json()).person;
  const listed = await (await request.get("/api/people/candidates")).json();
  const candidate = listed.candidates.find(
    (item: { leftPersonId: string; rightPersonId: string }) =>
      [item.leftPersonId, item.rightPersonId].includes(firstPerson.id) &&
      [item.leftPersonId, item.rightPersonId].includes(secondPerson.id),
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
  await request.patch(`/api/people/${firstPerson.id}`, {
    data: { version: firstPerson.version, aliases: [] },
  });
  const after = await (await request.get("/api/people/candidates")).json();
  const retained = after.candidates.find(
    (item: { id: string }) => item.id === candidate.id,
  );
  expect(retained?.status).toBe("keep_separate");
  expect(retained?.evidence).toEqual([]);
});

test("rejects altered decision payloads for a reused request ID", async ({
  request,
}) => {
  const alias = `M25 decision replay ${id()}`;
  const first = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 Decision One ${id()}`,
      aliases: [alias],
    },
  });
  const second = await request.post("/api/people", {
    data: {
      requestId: id(),
      displayName: `M25 Decision Two ${id()}`,
      aliases: [alias],
    },
  });
  const oneId = (await first.json()).person.id;
  const twoId = (await second.json()).person.id;
  const listed = await (await request.get("/api/people/candidates")).json();
  const candidate = listed.candidates.find(
    (item: { leftPersonId: string; rightPersonId: string }) =>
      [item.leftPersonId, item.rightPersonId].includes(oneId) &&
      [item.leftPersonId, item.rightPersonId].includes(twoId),
  );
  expect(candidate).toBeTruthy();
  const requestId = id();
  const accepted = await request.patch(
    `/api/people/candidates/${candidate.id}`,
    {
      data: {
        requestId,
        version: candidate.version,
        decision: "keep_separate",
      },
    },
  );
  expect(accepted.ok()).toBeTruthy();
  const alteredDecision = await request.patch(
    `/api/people/candidates/${candidate.id}`,
    {
      data: {
        requestId,
        version: candidate.version,
        decision: "approval_for_later_merge",
      },
    },
  );
  expect(alteredDecision.status()).toBe(409);
  const alteredVersion = await request.patch(
    `/api/people/candidates/${candidate.id}`,
    {
      data: {
        requestId,
        version: candidate.version + 1,
        decision: "keep_separate",
      },
    },
  );
  expect(alteredVersion.status()).toBe(409);
});

test("native People editor keeps same-name identities separate on desktop and phone", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.DATABASE_URL,
    "M25 People editor journey requires one local disposable database run.",
  );
  const displayName = `M25 UI Person ${id()}`;
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      value: undefined,
      configurable: true,
    });
  });
  await page.goto("/library?view=people");
  await expect(page.getByRole("tab", { name: "People" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "Add person" }).click();
  await page.getByLabel("Display name").fill(displayName);
  await page.getByLabel("Aliases").fill("UI alias to remove");
  await page.getByLabel("Private notes").fill("Synthetic editor note");
  await page.getByRole("button", { name: "Save person" }).click();
  await expect(
    page.locator(".people-card").filter({ hasText: displayName }),
  ).toHaveCount(1);

  await page.getByRole("button", { name: "Add person" }).click();
  await page.getByLabel("Display name").fill(displayName);
  await page.getByRole("button", { name: "Save person" }).click();
  await expect(
    page.locator(".people-card").filter({ hasText: displayName }),
  ).toHaveCount(2);
  const review = page.getByRole("region", { name: "Possible matches" });
  await expect(review).toContainText(displayName);
  await expect(review).toContainText("Status: pending");

  const firstCard = page
    .locator(".people-card")
    .filter({ hasText: "UI alias to remove" });
  await firstCard.getByRole("button", { name: "Edit person" }).click();
  await expect(
    page.getByRole("heading", { name: "Edit person" }),
  ).toBeVisible();
  await page.getByLabel("Aliases").fill("");
  await page.getByLabel("Private notes").fill("Edited synthetic note");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.locator(".people-card").filter({ hasText: "Edited synthetic note" }),
  ).toHaveCount(1);
  await expect(
    page.locator(".people-card").filter({ hasText: "UI alias to remove" }),
  ).toHaveCount(0);

  const sameNameCandidate = review
    .locator(".people-candidate")
    .filter({ hasText: displayName });
  await expect(sameNameCandidate).toHaveCount(1);
  await sameNameCandidate
    .getByRole("button", { name: "Keep separate" })
    .click();
  await expect(sameNameCandidate).toContainText("Status: keep separate");
  const search = await request.get(
    `/api/search?q=${encodeURIComponent(displayName)}`,
  );
  expect(JSON.stringify(await search.json())).not.toContain(displayName);
});
