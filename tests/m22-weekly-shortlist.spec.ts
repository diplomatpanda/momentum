import { expect, test } from "@playwright/test";
import { mondayForCivilDate, parseCivilDate } from "../lib/weekly-shortlist";
import { isLocalTestTarget } from "./local-test-target";

test.describe("M22 weekly shortlist contract", () => {
  test("normalizes civil dates to Monday without timezone assumptions", () => {
    expect(parseCivilDate("2026-01-05")).toBe("2026-01-05");
    expect(mondayForCivilDate("2026-01-11")).toBe("2026-01-05");
    expect(mondayForCivilDate("2026-01-12")).toBe("2026-01-12");
    expect(parseCivilDate("2026-02-29")).toBeNull();
    expect(parseCivilDate("2026-02-30")).toBeNull();
    expect(parseCivilDate("2026-1-05")).toBeNull();
  });

  test("rejects an implicit date and malformed writes", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run API checks on a local database.",
    );
    const missing = await request.get("/api/weekly-shortlist");
    expect(missing.status()).toBe(400);
    const malformed = await request.put(
      "/api/weekly-shortlist?date=2026-01-05",
      {
        data: { expectedVersion: 0, questIds: ["not-a-uuid"] },
      },
    );
    expect(malformed.status()).toBe(400);
  });

  test("saves an ordered list and rejects stale concurrent versions", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run API checks on a local database.",
    );
    const projectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: `M22 ${crypto.randomUUID()}`,
      },
    });
    const project = (await projectResponse.json()).project;
    const quest = async (title: string) =>
      (
        await (
          await request.post("/api/quests", {
            data: {
              requestId: crypto.randomUUID(),
              title,
              projectId: project.id,
            },
          })
        ).json()
      ).quest;
    const alpha = await quest("Alpha");
    const beta = await quest("Beta");
    const date = "2026-01-05";
    try {
      const initial = await request.get(`/api/weekly-shortlist?date=${date}`);
      expect((await initial.json()).week.version).toBe(0);
      const simultaneous = await Promise.all([
        request.put(`/api/weekly-shortlist?date=${date}`, {
          data: { expectedVersion: 0, questIds: [beta.id, alpha.id] },
        }),
        request.put(`/api/weekly-shortlist?date=${date}`, {
          data: { expectedVersion: 0, questIds: [alpha.id] },
        }),
      ]);
      expect(simultaneous.map((response) => response.status()).sort()).toEqual([
        200, 409,
      ]);
      const first = simultaneous.find((response) => response.status() === 200)!;
      const saved = (await first.json()).week;
      expect(saved.quests.length).toBeGreaterThan(0);
      expect(saved.quests[0]).toMatchObject({
        project: { id: project.id, name: project.name },
      });
      expect(saved.quests.map((item: { id: string }) => item.id)).toEqual(
        saved.quests.length === 2 ? [beta.id, alpha.id] : [alpha.id],
      );
      const stale = simultaneous.find((response) => response.status() === 409)!;
      expect(
        (await stale.json()).week.quests.map((item: { id: string }) => item.id),
      ).toEqual(saved.quests.map((item: { id: string }) => item.id));
      const latestAlpha = (
        await (await request.get(`/api/quests/${alpha.id}`)).json()
      ).quest;
      expect(latestAlpha.status).toBe("ready");
    } finally {
      const latest = (
        await (await request.get(`/api/projects/${project.id}`)).json()
      ).project;
      await request.patch(`/api/projects/${project.id}`, {
        data: { version: latest.version, state: "archived" },
      });
    }
  });
});
