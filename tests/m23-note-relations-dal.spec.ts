import AxeBuilder from "@axe-core/playwright";
import { createHash, randomUUID } from "node:crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { createJiti } from "jiti";
import { isLocalTestTarget } from "./local-test-target";

function loadNoteRelationDal() {
  // The fixture calls the DAL from a Playwright worker outside Next.js.
  const jiti = createJiti(__filename, {
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  return jiti.import<typeof import("../lib/db/note-relations")>(
    "../lib/db/note-relations.ts",
  );
}

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL ||
      !isLocalTestTarget(baseURL),
    "Run DAL proofs against a disposable local database.",
  );
});

async function createItem(request: APIRequestContext, text: string) {
  const response = await request.post("/api/library", {
    data: { text, requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as {
    id: string;
    title: string;
    body: string;
    version: number;
  };
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
}

test("relation DAL replays, CAS-updates, reports stale source and hides retired rows", async ({
  request,
}) => {
  const {
    createNoteRelation,
    getNoteRelationContext,
    listForwardNoteRelations,
    retireNoteRelation,
    NoteRelationConflictError,
  } = await loadNoteRelationDal();
  const source = await createItem(request, "[[Target#Garden|read this]]\n");
  const target = await createItem(request, "# Garden\nbody\n^garden-block\n");
  const input = {
    requestId: randomUUID(),
    callerId: `fixture:${randomUUID()}`,
    importId: "m23-fixture",
    sourceItemId: source.id,
    sourceVersion: source.version,
    sourceChecksum: sha256(source.body),
    occurrenceLocator: "line:1:0",
    rawTarget: "Target",
    rawFragment: "Garden",
    rawLabel: "read this",
    relationType: "link" as const,
    targetItemId: target.id,
    targetStatus: "resolved" as const,
    anchorStatus: "resolved" as const,
  };
  try {
    const first = await createNoteRelation({
      ...input,
      sourceChecksum: input.sourceChecksum.toUpperCase(),
    });
    expect(first).not.toBeNull();
    if (!first) throw new Error("Fixture relation was not created.");
    const replay = await createNoteRelation(input);
    expect(replay?.id).toBe(first?.id);
    expect(first.sourceChecksum).toBe(input.sourceChecksum);
    expect((await getNoteRelationContext(first.id))?.sourceStatus).toBe(
      "current",
    );
    await expect(
      createNoteRelation({
        ...input,
        requestId: randomUUID(),
        rawLabel: "changed",
      }),
    ).rejects.toBeInstanceOf(NoteRelationConflictError);
    const updated = await createNoteRelation({
      ...input,
      requestId: randomUUID(),
      rawLabel: "changed",
      expectedVersion: first.version,
    });
    expect(updated.version).toBe(first.version + 1);

    await expect(
      createNoteRelation({
        ...input,
        callerId: `foreign:${randomUUID()}`,
        targetCandidateIds: [randomUUID()],
      }),
    ).rejects.toThrow(/local owner/);
    await expect(
      createNoteRelation({ ...input, ownerKey: "other" }),
    ).rejects.toThrow(/local owner/);

    const changedTarget = "# Garden\n# Garden\n";
    const targetUpdate = await request.patch(`/api/library/${target.id}`, {
      data: {
        version: target.version,
        title: "Renamed target",
        body: changedTarget,
        context: null,
      },
    });
    expect(targetUpdate.ok()).toBeTruthy();
    const sourceUpdate = await request.patch(`/api/library/${source.id}`, {
      data: { version: source.version, title: "Renamed source", context: null },
    });
    expect(sourceUpdate.ok()).toBeTruthy();

    const context = await getNoteRelationContext(first.id);
    expect(context?.sourceStatus).toBe("stale");
    expect(context?.sourceContext.context.join("\n")).not.toContain(
      "/private/",
    );
    expect(context?.targetContext?.status).toBe("ambiguous");
    const api = await request.get(`/api/library/relations/${first.id}`);
    expect(api.ok()).toBeTruthy();
    const payload = await api.json();
    expect(payload.sourceBody).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain("/private/");

    const archived = await request.patch(`/api/library/${target.id}`, {
      data: {
        version: (await (await request.get(`/api/library/${target.id}`)).json())
          .item.version,
        status: "archived",
      },
    });
    expect(archived.ok()).toBeTruthy();
    const archivedRelations = await listForwardNoteRelations(source.id);
    expect(archivedRelations).toHaveLength(1);
    expect(archivedRelations[0]?.target?.status).toBe("archived");
    const retired = await retireNoteRelation(first.id, updated.version);
    expect(retired.relationStatus).toBe("retired");
    expect(await listForwardNoteRelations(source.id)).toEqual([]);
  } finally {
    await request.delete(`/api/library/${source.id}`);
    await request.delete(`/api/library/${target.id}`);
  }
});

test("triages a source reference, then replays an explicit fixture resolution", async ({
  request,
  page,
}) => {
  const { createNoteRelation, getNoteRelationContext, retireNoteRelation } =
    await loadNoteRelationDal();
  const marker = randomUUID().slice(0, 8);
  const source = await createItem(request, `[[Unresolved ${marker}]]`);
  const target = await createItem(request, `Explicit target ${marker}`);
  const input = {
    requestId: randomUUID(),
    callerId: `fixture:${randomUUID()}`,
    sourceItemId: source.id,
    sourceVersion: source.version,
    sourceChecksum: sha256(source.body),
    occurrenceLocator: "line:1:0",
    rawTarget: `Unresolved ${marker}`,
    relationType: "link" as const,
    targetStatus: "unresolved" as const,
    anchorStatus: "none" as const,
  };
  const unresolved = await createNoteRelation(input);
  try {
    await page.goto("/library");
    await page.getByText("More in Library", { exact: true }).click();
    await page.getByRole("link", { name: "Unresolved note links" }).click();
    await expect(page).toHaveURL(/\/library\/relations$/);
    const entry = page.locator(`a[href="/library/relations/${unresolved.id}"]`);
    await expect(entry).toBeVisible();
    await entry.press("Enter");
    await page.getByText("Source occurrence", { exact: true }).click();
    await expect(page.getByLabel("Original source context")).toContainText(
      input.rawTarget,
    );
    await expect(
      page.getByRole("link", { name: "Open canonical target" }),
    ).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    const reviewed = {
      ...input,
      requestId: randomUUID(),
      expectedVersion: unresolved.version,
      targetItemId: target.id,
      targetStatus: "resolved" as const,
    };
    const resolved = await createNoteRelation(reviewed);
    expect(await createNoteRelation(reviewed)).toEqual(resolved);
    expect(resolved).toMatchObject({
      id: unresolved.id,
      requestId: reviewed.requestId,
      version: unresolved.version + 1,
      sourceChecksum: unresolved.sourceChecksum,
    });
    expect((await getNoteRelationContext(resolved.id))?.sourceStatus).toBe(
      "current",
    );
    await page.reload();
    await expect(
      page.getByRole("link", { name: "Open canonical target" }),
    ).toHaveAttribute("href", `/library/${target.id}`);
    await page.goto("/library/relations");
    await expect(entry).toHaveCount(0);
  } finally {
    const current = await getNoteRelationContext(unresolved.id);
    if (current)
      await retireNoteRelation(unresolved.id, current.relation.version);
    await request.delete(`/api/library/${source.id}`);
    await request.delete(`/api/library/${target.id}`);
  }
});

test("relation resolution and undo use the relation version", async ({
  request,
}) => {
  const { createNoteRelation, retireNoteRelation } =
    await loadNoteRelationDal();
  const marker = randomUUID().slice(0, 8);
  const source = await createItem(request, `Unresolved source ${marker}`);
  const target = await createItem(request, `Canonical target ${marker}`);
  const relation = await createNoteRelation({
    requestId: randomUUID(),
    callerId: `fixture:${randomUUID()}`,
    sourceItemId: source.id,
    sourceVersion: source.version,
    sourceChecksum: sha256(source.body),
    occurrenceLocator: "line:1:0",
    rawTarget: `Canonical target ${marker}`,
    relationType: "link",
    targetStatus: "unresolved",
    anchorStatus: "none",
  });
  try {
    const resolvedResponse = await request.post(
      `/api/library/relations/${relation.id}`,
      {
        data: {
          action: "resolve",
          version: relation.version,
          targetItemId: target.id,
        },
      },
    );
    expect(resolvedResponse.ok()).toBeTruthy();
    const resolved = (await resolvedResponse.json()).relation;
    expect(resolved.target_item_id ?? resolved.targetItemId).toBe(target.id);
    const stale = await request.post(`/api/library/relations/${relation.id}`, {
      data: { action: "restore", version: relation.version },
    });
    expect(stale.status()).toBe(409);
    const restoredResponse = await request.post(
      `/api/library/relations/${relation.id}`,
      { data: { action: "restore", version: resolved.version } },
    );
    expect(restoredResponse.ok()).toBeTruthy();
    expect((await restoredResponse.json()).relation.targetStatus).toBe(
      "unresolved",
    );
  } finally {
    const { getNoteRelationContext } = await loadNoteRelationDal();
    const current = await getNoteRelationContext(relation.id);
    if (current)
      await retireNoteRelation(relation.id, current.relation.version);
    await request.delete(`/api/library/${source.id}`);
    await request.delete(`/api/library/${target.id}`);
  }
});

test("manual resolution restores an ambiguous candidate set and rejects stale sources", async ({
  page,
  request,
}) => {
  const { createNoteRelation, getNoteRelationContext, retireNoteRelation } =
    await loadNoteRelationDal();
  const marker = randomUUID().slice(0, 8);
  const source = await createItem(request, `Ambiguous source ${marker}`);
  const targetA = await createItem(request, `Candidate A ${marker}`);
  const targetB = await createItem(request, `Candidate B ${marker}`);
  const relation = await createNoteRelation({
    requestId: randomUUID(),
    callerId: `fixture:${randomUUID()}`,
    sourceItemId: source.id,
    sourceVersion: source.version,
    sourceChecksum: sha256(source.body),
    occurrenceLocator: "line:1:0",
    rawTarget: `Candidate ${marker}`,
    relationType: "link",
    targetStatus: "ambiguous",
    anchorStatus: "none",
    targetCandidateIds: [targetA.id, targetB.id],
  });
  try {
    await page.goto(
      "/library/relations?candidates=with&target=" +
        encodeURIComponent("Candidate " + marker),
    );
    const row = page
      .getByRole("listitem")
      .filter({
        has: page.locator('a[href="/library/relations/' + relation.id + '"]'),
      })
      .last();
    await row.getByRole("button", { name: "Defer until next session" }).click();
    await expect(
      page.locator('a[href="/library/relations/' + relation.id + '"]'),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: /Start next repair session/ })
      .click();
    await page
      .locator('a[href="/library/relations/' + relation.id + '"]')
      .click();
    await page
      .getByRole("checkbox", { name: "Compare " + targetA.title })
      .check();
    await page
      .getByRole("checkbox", { name: "Compare " + targetB.title })
      .check();
    const comparison = page.getByRole("region", {
      name: "Compare source and candidates",
    });
    await expect(
      comparison.getByRole("heading", { name: targetA.title }),
    ).toBeVisible();
    await expect(
      comparison.getByRole("heading", { name: targetB.title }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const resolvedResponse = await request.post(
      `/api/library/relations/${relation.id}`,
      {
        data: {
          action: "resolve",
          version: relation.version,
          targetItemId: targetA.id,
        },
      },
    );
    expect(resolvedResponse.ok()).toBeTruthy();
    const resolved = (await resolvedResponse.json()).relation;
    expect(resolved.targetCandidateIds).toEqual([]);

    const restoredResponse = await request.post(
      `/api/library/relations/${relation.id}`,
      { data: { action: "restore", version: resolved.version } },
    );
    expect(restoredResponse.ok()).toBeTruthy();
    const restored = (await restoredResponse.json()).relation;
    expect(restored.targetStatus).toBe("ambiguous");
    expect(restored.targetCandidateIds).toEqual([targetA.id, targetB.id]);

    const changedSource = await request.patch(`/api/library/${source.id}`, {
      data: {
        version: source.version,
        title: source.title,
        context: null,
        body: `${source.body}\nChanged before resolution.`,
      },
    });
    expect(changedSource.ok()).toBeTruthy();
    const staleRelation = await createNoteRelation({
      requestId: randomUUID(),
      callerId: `fixture:${randomUUID()}`,
      sourceItemId: source.id,
      sourceVersion: source.version,
      sourceChecksum: sha256(source.body),
      occurrenceLocator: "line:1:0",
      rawTarget: `Candidate ${marker}`,
      relationType: "link",
      targetStatus: "ambiguous",
      anchorStatus: "none",
      targetCandidateIds: [targetA.id, targetB.id],
    });
    const staleResponse = await request.post(
      `/api/library/relations/${staleRelation.id}`,
      {
        data: {
          action: "resolve",
          version: staleRelation.version,
          targetItemId: targetA.id,
        },
      },
    );
    expect(staleResponse.status()).toBe(400);
    const staleContext = await getNoteRelationContext(staleRelation.id);
    if (staleContext)
      await retireNoteRelation(staleRelation.id, staleContext.relation.version);
  } finally {
    const current = await getNoteRelationContext(relation.id);
    if (current)
      await retireNoteRelation(relation.id, current.relation.version);
    await request.delete(`/api/library/${source.id}`);
    await request.delete(`/api/library/${targetA.id}`);
    await request.delete(`/api/library/${targetB.id}`);
  }
});

test("browser note graph navigates forward links and backlinks with truthful state", async ({
  page,
  request,
}) => {
  const { createNoteRelation, retireNoteRelation } =
    await loadNoteRelationDal();
  const source = await createItem(
    request,
    `Source body ${randomUUID()}\n[[M23 target#Garden|read this]]\n`,
  );
  const target = await createItem(
    request,
    `M23 target\n# Garden\nTarget body ${randomUUID()}\n^garden-block\n`,
  );
  const relation = await createNoteRelation({
    requestId: randomUUID(),
    callerId: `fixture:${randomUUID()}`,
    importId: `m23-browser-${randomUUID()}`,
    sourceItemId: source.id,
    sourceVersion: source.version,
    sourceChecksum: sha256(source.body),
    occurrenceLocator: "line:2:0",
    rawTarget: "M23 target",
    rawFragment: "Garden",
    rawLabel: "read this",
    relationType: "link",
    targetItemId: target.id,
    targetStatus: "resolved",
    anchorStatus: "resolved",
  });
  expect(relation).not.toBeNull();
  if (!relation) throw new Error("Browser relation fixture was not created.");

  try {
    await page.goto(`/library/${source.id}`);
    const graph = page.getByRole("region", { name: "Note links" });
    const forward = graph
      .getByRole("heading", { name: "Forward links", exact: true })
      .locator("..");
    const forwardRow = forward.locator("li");
    await expect(
      forwardRow.getByRole("link", { name: target.title, exact: true }),
    ).toHaveAttribute("href", `/library/${target.id}`);
    await expect(forwardRow).toContainText("Forward link · link");
    await expect(
      forwardRow.getByRole("link", { name: "Context", exact: true }),
    ).toHaveAttribute("href", `/library/relations/${relation.id}`);
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);

    await forwardRow
      .getByRole("link", { name: target.title, exact: true })
      .click();
    await expect(page).toHaveURL(`/library/${target.id}`);
    const backlinks = page
      .getByRole("region", { name: "Note links" })
      .getByRole("heading", { name: "Backlinks", exact: true })
      .locator("..");
    const backlinkRow = backlinks.locator("li");
    await expect(
      backlinkRow.getByRole("link", { name: source.title, exact: true }),
    ).toHaveAttribute("href", `/library/${source.id}`);
    await expect(backlinkRow).toContainText("Backlink · link");
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);

    await backlinkRow
      .getByRole("link", { name: "Context", exact: true })
      .click();
    await expect(page).toHaveURL(`/library/relations/${relation.id}`);
    await expect(
      page.getByRole("heading", { level: 1, name: target.title, exact: true }),
    ).toBeVisible();
    await page.locator("details.note-context-source summary").click();
    await expect(page.getByText("Source occurrence: current")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Back to source note", exact: true }),
    ).toHaveAttribute("href", `/library/${source.id}`);
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);

    const sourceUpdate = await request.patch(`/api/library/${source.id}`, {
      data: {
        version: source.version,
        title: source.title,
        body: `${source.body}\nChanged after import.`,
        context: null,
      },
    });
    expect(sourceUpdate.ok()).toBeTruthy();
    await page.reload();
    await page.locator("details.note-context-source summary").click();
    await expect(page.getByText("Source occurrence: stale")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const archive = await request.patch(`/api/library/${target.id}`, {
      data: { version: target.version, status: "archived" },
    });
    expect(archive.ok()).toBeTruthy();
    await page.goto(`/library/${target.id}`);
    await expect(
      page.getByText("Archived", { exact: true }).first(),
    ).toBeVisible();
    const archivedBacklinks = page
      .getByRole("region", { name: "Note links" })
      .getByRole("heading", { name: "Backlinks", exact: true })
      .locator("..");
    await expect(
      archivedBacklinks
        .locator("li")
        .getByRole("link", { name: source.title, exact: true }),
    ).toHaveAttribute("href", `/library/${source.id}`);
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);
  } finally {
    await retireNoteRelation(relation.id, relation.version).catch(
      () => undefined,
    );
    await request.delete(`/api/library/${source.id}`);
    await request.delete(`/api/library/${target.id}`);
  }
});
