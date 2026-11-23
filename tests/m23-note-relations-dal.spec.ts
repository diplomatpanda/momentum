import { createHash, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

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

test("relation DAL replays, CAS-updates, reports stale source and hides retired rows", async ({
  request,
}) => {
  const {
    createNoteRelation,
    getNoteRelationContext,
    listForwardNoteRelations,
    retireNoteRelation,
    NoteRelationConflictError,
  } = await import("../lib/db/note-relations");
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
