import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

type Item = {
  id: string;
  title: string;
  version: number;
  status: "active" | "archived";
};

type Member = {
  id: string;
  itemId: string;
  memberStatus: "active" | "removed";
  decision: string;
  version: number;
};

type Collection = {
  id: string;
  version: number;
  members: Member[];
  status: "active" | "archived";
};

test.describe("M23-03 manual review collections", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL) ||
        !process.env.TEST_DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Use a disposable local database.",
    );
  });

  test("keeps canonical items reviewable across desktop and phone widths", async ({
    page,
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const items: Item[] = [];
    let collectionId: string | undefined;
    try {
      for (const title of [
        "M23 guide one",
        "M23 guide two",
        "M23 guide three",
      ]) {
        const created = await request.post("/api/library", {
          data: {
            text: title + " " + crypto.randomUUID(),
            requestId: crypto.randomUUID(),
          },
        });
        expect(created.status()).toBe(201);
        const createdItem = (await created.json()).item as Item;
        const renamed = await request.patch(`/api/library/${createdItem.id}`, {
          data: {
            version: createdItem.version,
            title,
            context: "M23 synthetic collection fixture",
          },
        });
        expect(renamed.status()).toBe(200);
        items.push((await renamed.json()).item as Item);
      }

      const createdCollection = await request.post("/api/collections", {
        data: { name: "M23 manual guide", requestId: crypto.randomUUID() },
      });
      expect(createdCollection.status()).toBe(200);
      let collection = (await createdCollection.json())
        .collection as Collection;
      collectionId = collection.id;

      const mutate = async (payload: Record<string, unknown>) => {
        const response = await request.post(
          `/api/collections/${collection.id}/actions`,
          {
            data: {
              requestId: crypto.randomUUID(),
              collectionVersion: collection.version,
              ...payload,
            },
          },
        );
        expect(response.status()).toBe(200);
        collection = (await response.json()).collection as Collection;
        return collection;
      };

      await mutate({
        action: "add",
        itemId: items[0].id,
        itemVersion: items[0].version,
      });
      await mutate({
        action: "add",
        itemId: items[1].id,
        itemVersion: items[1].version,
      });
      await mutate({
        action: "add",
        itemId: items[2].id,
        itemVersion: items[2].version,
      });

      const firstMember = collection.members.find(
        (member) => member.itemId === items[0].id,
      )!;
      const replayRequestId = crypto.randomUUID();
      const replayPayload = {
        requestId: replayRequestId,
        action: "decision",
        collectionVersion: collection.version,
        itemId: items[0].id,
        itemVersion: items[0].version,
        memberVersion: firstMember.version,
        decision: "accepted",
      };
      const firstDecision = await request.post(
        `/api/collections/${collection.id}/actions`,
        { data: replayPayload },
      );
      expect(firstDecision.status()).toBe(200);
      const firstDecisionBody = await firstDecision.json();
      collection = firstDecisionBody.collection as Collection;
      const [receipt] = await sql`
        SELECT octet_length(result::text)::int AS bytes
        FROM review_collection_action_receipts
        WHERE collection_id = ${collection.id} AND request_id = ${replayRequestId}
      `;
      expect(Number(receipt.bytes)).toBeLessThan(200);
      const replay = await request.post(
        `/api/collections/${collection.id}/actions`,
        { data: replayPayload },
      );
      expect(replay.status()).toBe(200);
      expect(await replay.json()).toEqual(firstDecisionBody);
      const mismatchedReplay = await request.post(
        `/api/collections/${collection.id}/actions`,
        { data: { ...replayPayload, decision: "deferred" } },
      );
      expect(mismatchedReplay.status()).toBe(409);

      await page.goto(`/collections/${collection.id}`);
      await expect(
        page.getByRole("heading", { name: "M23 manual guide" }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "M23 guide one" }),
      ).toHaveAttribute("href", `/library/${items[0].id}`);
      const memberList = page.getByRole("list", { name: "Collection items" });
      const acceptedMetadata = memberList.getByText(
        /saved version \d+ · accepted$/,
      );
      await expect(acceptedMetadata).toHaveCount(1);

      const secondRow = memberList.getByRole("listitem").filter({
        has: page.getByRole("link", { name: items[1].title, exact: true }),
      });
      const secondAccept = secondRow.getByRole("button", {
        name: "Accept",
        exact: true,
      });
      await secondAccept.focus();
      await expect(secondAccept).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(acceptedMetadata).toHaveCount(2);

      await secondRow
        .getByRole("button", { name: `Move ${items[1].title} up` })
        .click();
      await expect(memberList.getByRole("link")).toHaveText([
        items[1].title,
        items[0].title,
        items[2].title,
      ]);

      const beforeReplay = (
        await (await request.get(`/api/collections/${collection.id}`)).json()
      ).collection as Collection;
      const replayAfterMutation = await request.post(
        `/api/collections/${collection.id}/actions`,
        { data: replayPayload },
      );
      expect(replayAfterMutation.status()).toBe(200);
      expect((await replayAfterMutation.json()).collection.version).toBe(
        beforeReplay.version,
      );

      collection = (
        await (await request.get(`/api/collections/${collection.id}`)).json()
      ).collection;
      const acceptedMember = collection.members.find(
        (member) => member.itemId === items[0].id,
      )!;
      const removed = await request.post(
        `/api/collections/${collection.id}/actions`,
        {
          data: {
            requestId: crypto.randomUUID(),
            action: "remove",
            collectionVersion: collection.version,
            itemId: items[0].id,
            memberVersion: acceptedMember.version,
          },
        },
      );
      expect(removed.status()).toBe(200);
      collection = (await removed.json()).collection as Collection;
      expect(
        collection.members.find((member) => member.itemId === items[0].id),
      ).toMatchObject({
        memberStatus: "removed",
        decision: "accepted",
      });

      await page.reload();
      await page.getByRole("button", { name: "Archive collection" }).click();
      await expect(
        page.getByText("This collection is read-only until you restore it."),
      ).toBeVisible();
      await page.getByRole("button", { name: "Restore collection" }).click();
      await expect(page.getByText("Active", { exact: true })).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      ).toBe(true);

      for (const item of items) {
        const current = (
          await (await request.get(`/api/library/${item.id}`)).json()
        ).item as Item;
        expect(current.title).toBe(item.title);
        expect(current.version).toBe(item.version);
        const archived = await request.patch(`/api/library/${item.id}`, {
          data: { version: current.version, status: "archived" },
        });
        expect(archived.status()).toBe(200);
      }
    } finally {
      if (collectionId) {
        await sql`DELETE FROM review_collection_action_receipts WHERE collection_id=${collectionId}`;
        await sql`DELETE FROM review_collection_members WHERE collection_id=${collectionId}`;
        await sql`DELETE FROM review_collections WHERE id=${collectionId}`;
      }
      await sql.end();
    }
  });

  test("adds several saved items with the response version from each add", async ({
    page,
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const itemIds: string[] = [];
    let collectionId: string | undefined;
    try {
      const items: Item[] = [];
      const fixtureSuffix = crypto.randomUUID().slice(0, 8);
      for (const title of [
        `M23 batch one ${fixtureSuffix}`,
        `M23 batch two ${fixtureSuffix}`,
      ]) {
        const created = await request.post("/api/library", {
          data: {
            text: `${title} ${crypto.randomUUID()}`,
            requestId: crypto.randomUUID(),
          },
        });
        expect(created.status()).toBe(201);
        const item = (await created.json()).item as Item;
        itemIds.push(item.id);
        const renamed = await request.patch(`/api/library/${item.id}`, {
          data: {
            version: item.version,
            title,
            context: "M23 multi-add fixture",
          },
        });
        expect(renamed.status()).toBe(200);
        items.push((await renamed.json()).item as Item);
      }
      const createdCollection = await request.post("/api/collections", {
        data: { name: "M23 multi-add", requestId: crypto.randomUUID() },
      });
      expect(createdCollection.status()).toBe(200);
      const initial = (await createdCollection.json()).collection as {
        id: string;
        version: number;
      };
      collectionId = initial.id;

      const actionRequests: Record<string, unknown>[] = [];
      page.on("request", (requestEvent) => {
        if (
          requestEvent.method() === "POST" &&
          requestEvent.url().endsWith(`/api/collections/${initial.id}/actions`)
        ) {
          actionRequests.push(
            requestEvent.postDataJSON() as Record<string, unknown>,
          );
        }
      });
      await page.goto("/collections");
      const collectionRow = page.locator(".collection-index-list li").filter({
        has: page.locator(`a[href="/collections/${initial.id}"]`),
      });
      await expect(
        collectionRow.getByRole("link", { name: "Add first item" }),
      ).toBeVisible();
      await collectionRow.getByRole("link", { name: "Add first item" }).click();
      await expect(
        page.getByRole("heading", { name: "M23 multi-add" }),
      ).toBeVisible();
      await page.getByPlaceholder("Search saved items").fill(items[0].title);
      await expect(
        page.getByText(items[0].title, { exact: true }),
      ).toBeVisible();
      await page.getByPlaceholder("Search saved items").fill("");
      const candidateInput = (title: string) =>
        page
          .locator("label.collection-candidate-option")
          .filter({ hasText: title })
          .locator("input");
      await candidateInput(items[0].title).check();
      await candidateInput(items[1].title).check();
      await page.getByRole("button", { name: "Add selected (2)" }).click();
      await expect(page.getByText("2 items", { exact: true })).toBeVisible();
      await expect.poll(() => actionRequests.length).toBe(2);
      expect(actionRequests[0]?.collectionVersion).toBe(initial.version);
      expect(actionRequests[1]?.collectionVersion).toBe(initial.version + 1);
      expect(actionRequests.map((payload) => payload.itemId)).toEqual(
        expect.arrayContaining(items.map((item) => item.id)),
      );
    } finally {
      if (collectionId) {
        await sql`DELETE FROM review_collection_action_receipts WHERE collection_id=${collectionId}`;
        await sql`DELETE FROM review_collection_members WHERE collection_id=${collectionId}`;
        await sql`DELETE FROM review_collections WHERE id=${collectionId}`;
      }
      if (itemIds.length) {
        await sql`UPDATE content_items SET status='archived' WHERE id = ANY(${sql.array(itemIds, 2950)}::uuid[])`;
      }
      await sql.end();
    }
  });

  test("retires generated preview and refresh actions", async ({ request }) => {
    const created = await request.post("/api/collections", {
      data: {
        name: "M23 retired generated rule",
        requestId: crypto.randomUUID(),
      },
    });
    expect(created.status()).toBe(200);
    const collection = (await created.json()).collection as {
      id: string;
      version: number;
    };

    try {
      expect(
        (
          await request.post(
            `/api/collections/${collection.id}/generated-preview`,
            { data: { definition: {} } },
          )
        ).status(),
      ).toBe(404);

      const retiredAction = await request.post(
        `/api/collections/${collection.id}/actions`,
        {
          data: {
            requestId: crypto.randomUUID(),
            action: "generated_refresh",
            collectionVersion: collection.version,
          },
        },
      );
      expect(retiredAction.status()).toBe(400);
      expect((await retiredAction.json()).error).toContain(
        "Provide a request ID, action, and collection version",
      );
    } finally {
      const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
      await sql`DELETE FROM review_collection_action_receipts WHERE collection_id=${collection.id}`;
      await sql`DELETE FROM review_collections WHERE id=${collection.id}`;
      await sql.end();
    }
  });
});

test("shows a retryable unavailable state on both collection routes without a database", async ({
  baseURL,
  page,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) || Boolean(process.env.DATABASE_URL),
    "Run this fixture against a local app without a configured database.",
  );
  for (const path of ["/collections", `/collections/${crypto.randomUUID()}`]) {
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: "Collections unavailable" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute(
      "href",
      path,
    );
    await expect(page.getByText("No collections yet")).toHaveCount(0);
  }
});
