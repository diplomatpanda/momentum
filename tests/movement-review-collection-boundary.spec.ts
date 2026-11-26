import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test.describe("Movement Review managed collection boundary", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL) ||
        !process.env.TEST_DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Use a disposable local database.",
    );
  });

  test("derives managed identity, offers the dedicated workflow, and rejects generic writes", async ({
    page,
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const requestId = crypto.randomUUID();
    let itemId: string | undefined;
    try {
      const captured = await request.post("/api/library", {
        data: {
          requestId,
          kind: "Review",
          text: `Movement boundary fixture ${requestId}`,
        },
      });
      expect(captured.status()).toBe(201);
      itemId = (await captured.json()).item.id as string;

      const listed = await request.get("/api/collections");
      expect(listed.status()).toBe(200);
      const collections = (await listed.json()).collections as Array<{
        id: string;
        managed: string | null;
        requestId?: string;
      }>;
      const managed = collections.find(
        (collection) => collection.managed === "movement",
      );
      expect(managed).toBeDefined();
      expect(managed).not.toHaveProperty("requestId");

      const detail = await request.get(`/api/collections/${managed!.id}`);
      expect(detail.status()).toBe(200);
      const collection = (await detail.json()).collection as {
        id: string;
        version: number;
        managed: string | null;
        members: Array<{
          itemId: string;
          itemVersion: number;
          version: number;
        }>;
      };
      expect(collection.managed).toBe("movement");
      const member = collection.members.find(
        (candidate) => candidate.itemId === itemId,
      )!;

      await page.goto(`/collections/${managed!.id}`);
      await expect(
        page.getByRole("link", { name: "Open Movement Review" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: /Archive collection/ }),
      ).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Add item" })).toHaveCount(
        0,
      );
      await expect(page.getByRole("button", { name: /^Accept$/ })).toHaveCount(
        0,
      );
      await expect(page.getByRole("button", { name: /^Defer$/ })).toHaveCount(
        0,
      );
      await expect(page.getByRole("button", { name: /^Dismiss$/ })).toHaveCount(
        0,
      );
      await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0);
      await expect(
        page.getByRole("button", {
          name: /Edit rule|Refresh using saved rule/,
        }),
      ).toHaveCount(0);

      const genericActions: Array<Record<string, unknown>> = [
        { action: "archive" },
        { action: "add", itemId, itemVersion: member.itemVersion },
        { action: "reorder", orderedItemIds: [itemId] },
        {
          action: "decision",
          itemId,
          itemVersion: member.itemVersion,
          memberVersion: member.version,
          decision: "accepted",
        },
      ];
      for (const action of genericActions) {
        const response = await request.post(
          `/api/collections/${managed!.id}/actions`,
          {
            data: {
              requestId: crypto.randomUUID(),
              collectionVersion: collection.version,
              ...action,
            },
          },
        );
        expect(response.status()).toBe(409);
        expect((await response.json()).error).toContain("dedicated workflow");
      }

      const definition = {
        version: 1,
        kind: "property-filter",
        clauses: [{ property: "stage", operator: "equals", value: "ready" }],
        sort: [{ property: "priority", direction: "asc" }],
        limit: 100,
      };
      const preview = await request.post(
        `/api/collections/${managed!.id}/generated-preview`,
        { data: { definition } },
      );
      expect(preview.status()).toBe(409);
      expect((await preview.json()).error).toContain("dedicated workflow");

      const generatedRefresh = await request.post(
        `/api/collections/${managed!.id}/actions`,
        {
          data: {
            requestId: crypto.randomUUID(),
            action: "generated_refresh",
            collectionVersion: collection.version,
            useSavedRule: true,
          },
        },
      );
      expect(generatedRefresh.status()).toBe(409);
      expect((await generatedRefresh.json()).error).toContain(
        "dedicated workflow",
      );
    } finally {
      if (itemId) {
        await sql`DELETE FROM review_collection_members WHERE item_id=${itemId}`;
        await sql`DELETE FROM movement_review_items WHERE content_item_id=${itemId}`;
        await sql`DELETE FROM content_items WHERE id=${itemId}`;
      }
      await sql.end();
    }
  });
});
