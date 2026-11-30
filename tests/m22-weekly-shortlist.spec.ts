import { expect, test } from "@playwright/test";
import postgres from "postgres";
import {
  mondayForCivilDate,
  parseCivilDate,
  previousMondayForWeekStart,
} from "../lib/weekly-shortlist";
import { isLocalTestTarget } from "./local-test-target";

function uniquePastMonday() {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(
    date.getUTCDate() -
      ((date.getUTCDay() + 6) % 7) -
      (1 + (Number.parseInt(crypto.randomUUID().slice(0, 8), 16) % 50000)) * 7,
  );
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function nextMonday(value: string) {
  const date = parseCivilDate(value);
  if (!date) throw new Error(`Invalid test Monday: ${value}`);
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 7));
  return [
    next.getUTCFullYear(),
    String(next.getUTCMonth() + 1).padStart(2, "0"),
    String(next.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

test.describe("M22 weekly shortlist contract", () => {
  test("normalizes civil dates to Monday without timezone assumptions", () => {
    expect(parseCivilDate("2026-01-05")).toBe("2026-01-05");
    expect(mondayForCivilDate("2026-01-11")).toBe("2026-01-05");
    expect(mondayForCivilDate("2026-01-12")).toBe("2026-01-12");
    expect(nextMonday("2026-12-28")).toBe("2027-01-04");
    expect(previousMondayForWeekStart("2027-01-04")).toBe("2026-12-28");
    expect(parseCivilDate("2026-02-29")).toBeNull();
    expect(parseCivilDate("2026-02-30")).toBeNull();
    expect(parseCivilDate("2026-1-05")).toBeNull();
  });

  test("offers explicit carry-forward history and derives follow-through state", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run API checks on a disposable local database.",
    );
    const projectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: `M22 history ${crypto.randomUUID()}`,
      },
    });
    const project = (await projectResponse.json()).project;
    const create = async (title: string) =>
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
    const alpha = await create("History Alpha");
    const beta = await create("History Beta");
    const previous = uniquePastMonday();
    const current = nextMonday(previous);
    try {
      const previousSaved = await request.put(
        `/api/weekly-shortlist?date=${previous}`,
        { data: { expectedVersion: 0, questIds: [beta.id, alpha.id] } },
      );
      expect(previousSaved.ok()).toBeTruthy();
      const previousBody = await previousSaved.json();
      expect(previousBody.week.version).toBe(1);

      const currentBefore = await (
        await request.get(`/api/weekly-shortlist?date=${current}`)
      ).json();
      expect(currentBefore.week.version).toBe(0);
      expect(
        currentBefore.previousWeek.quests.map((q: { id: string }) => q.id),
      ).toEqual([beta.id, alpha.id]);
      expect(currentBefore.previousWeek.version).toBe(1);

      const currentSaved = await request.put(
        `/api/weekly-shortlist?date=${current}`,
        { data: { expectedVersion: 0, questIds: [beta.id, alpha.id] } },
      );
      expect(currentSaved.ok()).toBeTruthy();
      const savedBody = await currentSaved.json();
      expect(savedBody.week.quests.map((q: { id: string }) => q.id)).toEqual([
        beta.id,
        alpha.id,
      ]);

      let betaState = (
        await (await request.get(`/api/quests/${beta.id}`)).json()
      ).quest;
      const blocked = await request.patch(`/api/quests/${beta.id}`, {
        data: {
          version: betaState.version,
          blockedReason: "Waiting on review",
        },
      });
      expect(blocked.ok()).toBeTruthy();
      betaState = (await blocked.json()).quest;
      const blockedWeek = await (
        await request.get(`/api/weekly-shortlist?date=${current}`)
      ).json();
      expect(
        blockedWeek.week.quests.find((q: { id: string }) => q.id === beta.id),
      ).toMatchObject({
        followThrough: "newly_blocked",
        blocker: "Waiting on review",
      });

      const completed = await request.patch(`/api/quests/${beta.id}`, {
        data: {
          version: betaState.version,
          status: "done",
          blockedReason: null,
        },
      });
      expect(completed.ok()).toBeTruthy();
      const completedWeek = await (
        await request.get(`/api/weekly-shortlist?date=${current}`)
      ).json();
      expect(
        completedWeek.week.quests.find((q: { id: string }) => q.id === beta.id),
      ).toMatchObject({ followThrough: "completed", blocker: null });

      const historyAfter = await (
        await request.get(`/api/weekly-shortlist?date=${previous}`)
      ).json();
      expect(historyAfter.week.version).toBe(1);
      expect(historyAfter.week.quests.map((q: { id: string }) => q.id)).toEqual(
        [beta.id, alpha.id],
      );
    } finally {
      const latest = (
        await (await request.get(`/api/projects/${project.id}`)).json()
      ).project;
      if (latest.state !== "archived")
        await request.patch(`/api/projects/${project.id}`, {
          data: { version: latest.version, state: "archived" },
        });
    }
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
    const malformedMixed = await request.put(
      "/api/weekly-shortlist?date=2026-01-05",
      {
        data: {
          expectedVersion: 0,
          items: [{ kind: "unknown", id: crypto.randomUUID() }],
        },
      },
    );
    expect(malformedMixed.status()).toBe(400);
  });

  test("saves a mixed task and quest list while retaining the legacy task API", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run mixed Weekly checks on a disposable local database.",
    );
    const projectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: "M22 mixed " + crypto.randomUUID(),
      },
    });
    const project = (await projectResponse.json()).project;
    const taskResponse = await request.post("/api/tasks", {
      data: {
        requestId: crypto.randomUUID(),
        title: "Mixed task",
        projectId: project.id,
      },
    });
    expect(taskResponse.status()).toBe(201);
    const task = (await taskResponse.json()).task;
    const groupResponse = await request.post("/api/quest-groups", {
      data: {
        requestId: crypto.randomUUID(),
        title: "Mixed quest",
        projectId: project.id,
      },
    });
    expect(groupResponse.status()).toBe(201);
    const groupId = (await groupResponse.json()).quest.id;
    const groupBefore = (
      await (await request.get("/api/quest-groups/" + groupId)).json()
    ).quest;
    const membership = await request.patch("/api/quest-groups/" + groupId, {
      data: {
        version: groupBefore.version,
        membership: { taskId: task.id, action: "add" },
      },
    });
    expect(membership.ok()).toBeTruthy();
    const date = uniquePastMonday();
    const next = nextMonday(date);
    try {
      const mixed = await request.put("/api/weekly-shortlist?date=" + date, {
        data: {
          expectedVersion: 0,
          items: [
            { kind: "task", id: task.id },
            { kind: "quest", id: groupId },
          ],
        },
      });
      expect(mixed.ok()).toBeTruthy();
      const mixedBody = await mixed.json();
      expect(
        mixedBody.suggestions.every(
          (item: { kind: string }) => item.kind === "task",
        ),
      ).toBeTruthy();
      expect(
        mixedBody.week.items.map((item: { kind: string; id: string }) => [
          item.kind,
          item.id,
        ]),
      ).toEqual([
        ["task", task.id],
        ["quest", groupId],
      ]);
      expect(mixedBody.week.items[1].progress).toEqual({
        completed: 0,
        total: 1,
      });

      const reordered = await request.put(
        "/api/weekly-shortlist?date=" + date,
        {
          data: {
            expectedVersion: mixedBody.week.version,
            items: [
              { kind: "quest", id: groupId },
              { kind: "task", id: task.id },
            ],
          },
        },
      );
      expect(reordered.ok()).toBeTruthy();
      expect(
        (await reordered.json()).week.items.map(
          (item: { kind: string }) => item.kind,
        ),
      ).toEqual(["quest", "task"]);

      const legacy = await request.put("/api/weekly-shortlist?date=" + next, {
        data: { expectedVersion: 0, questIds: [task.id] },
      });
      expect(legacy.ok()).toBeTruthy();
      expect((await legacy.json()).week.items[0]).toMatchObject({
        kind: "task",
        id: task.id,
      });
    } finally {
      const latest = (
        await (await request.get("/api/projects/" + project.id)).json()
      ).project;
      if (latest.state !== "archived")
        await request.patch("/api/projects/" + project.id, {
          data: { version: latest.version, state: "archived" },
        });
    }
  });

  test("returns at most three deterministic unblocked active-work suggestions", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run API checks on a disposable local database.",
    );
    const projectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: `M22 candidates ${crypto.randomUUID()}`,
      },
    });
    const project = (await projectResponse.json()).project;
    const createQuest = async (title: string, blockedReason?: string) =>
      (
        await (
          await request.post("/api/quests", {
            data: {
              requestId: crypto.randomUUID(),
              title,
              projectId: project.id,
              ...(blockedReason ? { blockedReason } : {}),
            },
          })
        ).json()
      ).quest;
    const promote = async <T extends { id: string; version: number }>(
      quest: T,
    ) => {
      const response = await request.patch(`/api/quests/${quest.id}`, {
        data: { version: quest.version, status: "in_progress" },
      });
      expect(response.ok()).toBeTruthy();
      return ((await response.json()) as { quest: T }).quest;
    };
    const alpha = await promote(await createQuest("Candidate Alpha"));
    const beta = await promote(await createQuest("Candidate Beta"));
    const delta = await promote(await createQuest("Candidate Delta"));
    const blocked = await createQuest("Blocked candidate", "Waiting");
    const prerequisite = await createQuest(
      "Incomplete prerequisite",
      "Waiting for an input",
    );
    const dependent = await createQuest("Incomplete dependent");
    const prerequisiteLink = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteQuestId: prerequisite.id,
        },
      },
    );
    expect(prerequisiteLink.status()).toBe(201);
    const date = uniquePastMonday();
    try {
      const first = await request.get(`/api/weekly-shortlist?date=${date}`);
      const firstBody = await first.json();
      const secondBody = await (
        await request.get(`/api/weekly-shortlist?date=${date}`)
      ).json();
      expect(firstBody.suggestions).toHaveLength(3);
      expect(firstBody.suggestions).toEqual(secondBody.suggestions);
      const suggestionIds = firstBody.suggestions.map(
        (suggestion: { id: string }) => suggestion.id,
      );
      expect(suggestionIds).toEqual(
        expect.arrayContaining([alpha.id, beta.id, delta.id]),
      );
      expect(suggestionIds).not.toContain(blocked.id);
      expect(suggestionIds).not.toContain(prerequisite.id);
      expect(suggestionIds).not.toContain(dependent.id);
      expect(firstBody.suggestions[0].reason).toMatch(
        /ready|start|progress|review/i,
      );
      const saved = await request.put(`/api/weekly-shortlist?date=${date}`, {
        data: { expectedVersion: 0, questIds: [beta.id] },
      });
      expect(saved.ok()).toBeTruthy();
      const afterSave = await (
        await request.get(`/api/weekly-shortlist?date=${date}`)
      ).json();
      expect(
        afterSave.week.quests.map((quest: { id: string }) => quest.id),
      ).toEqual([beta.id]);
      expect(
        afterSave.suggestions.map(
          (suggestion: { id: string }) => suggestion.id,
        ),
      ).not.toContain(beta.id);
    } finally {
      const latest = (
        await (await request.get(`/api/projects/${project.id}`)).json()
      ).project;
      if (latest.state !== "archived")
        await request.patch(`/api/projects/${project.id}`, {
          data: { version: latest.version, state: "archived" },
        });
    }
  });

  test("does not let a non-local run suppress a local suggestion", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL) || !process.env.DATABASE_URL,
      "Run against a disposable local database with DATABASE_URL.",
    );
    const projectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: `M22 owner scope ${crypto.randomUUID()}`,
      },
    });
    const project = (await projectResponse.json()).project;
    const questResponse = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        title: "Owner scoped candidate",
        projectId: project.id,
      },
    });
    const createdQuest = (await questResponse.json()).quest;
    const promotedQuest = await request.patch(
      `/api/quests/${createdQuest.id}`,
      {
        data: { version: createdQuest.version, status: "in_progress" },
      },
    );
    expect(promotedQuest.ok()).toBeTruthy();
    const quest = (await promotedQuest.json()).quest;
    const sql = postgres(process.env.DATABASE_URL!, {
      max: 1,
      prepare: false,
      onnotice: () => {},
    });
    const agentId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    try {
      await sql`
        INSERT INTO agents
          (id, owner_key, template_id, name, role, purpose, instructions, specialties)
        VALUES
          (${agentId}, 'other-owner', ${`m22-${agentId}`}, 'Other agent',
           'Fixture', 'Fixture', '', '{}')
      `;
      await sql`
        INSERT INTO agent_runs
          (id, owner_key, quest_id, agent_id, request_id, scenario, status)
        VALUES
          (${runId}, 'other-owner', ${quest.id}, ${agentId},
           ${crypto.randomUUID()}, 'draft', 'running')
      `;
      const body = await (
        await request.get(`/api/weekly-shortlist?date=${uniquePastMonday()}`)
      ).json();
      expect(body.suggestions.map((item: { id: string }) => item.id)).toContain(
        quest.id,
      );
    } finally {
      await sql`DELETE FROM agent_runs WHERE id=${runId}`;
      await sql`DELETE FROM agents WHERE id=${agentId}`;
      await sql.end({ timeout: 5 });
      const latest = (
        await (await request.get(`/api/projects/${project.id}`)).json()
      ).project;
      if (latest.state !== "archived")
        await request.patch(`/api/projects/${project.id}`, {
          data: { version: latest.version, state: "archived" },
        });
    }
  });

  test("reports completed prerequisites and excludes archived project work", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run API checks on a disposable local database.",
    );
    const projectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: `M22 reasons ${crypto.randomUUID()}`,
      },
    });
    const project = (await projectResponse.json()).project;
    const create = async (projectId: string, title: string) =>
      (
        await (
          await request.post("/api/quests", {
            data: {
              requestId: crypto.randomUUID(),
              title,
              projectId,
            },
          })
        ).json()
      ).quest;
    const prerequisite = await create(project.id, "Completed prerequisite");
    const dependent = await create(project.id, "Ready after prerequisite");
    const archivedProjectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: `M22 archived ${crypto.randomUUID()}`,
      },
    });
    const archivedProject = (await archivedProjectResponse.json()).project;
    const archivedQuest = await create(
      archivedProject.id,
      "Archived candidate",
    );
    try {
      const link = await request.post(
        `/api/quests/${dependent.id}/prerequisites`,
        {
          data: {
            requestId: crypto.randomUUID(),
            prerequisiteQuestId: prerequisite.id,
          },
        },
      );
      expect(link.status()).toBe(201);
      const completed = await request.patch(`/api/quests/${prerequisite.id}`, {
        data: { version: prerequisite.version, status: "done" },
      });
      expect(completed.ok()).toBeTruthy();
      const archived = await request.patch(
        `/api/projects/${archivedProject.id}`,
        { data: { version: archivedProject.version, state: "archived" } },
      );
      expect(archived.ok()).toBeTruthy();
      const body = await (
        await request.get(`/api/weekly-shortlist?date=${uniquePastMonday()}`)
      ).json();
      const dependentSuggestion = body.suggestions.find(
        (item: { id: string }) => item.id === dependent.id,
      );
      expect(dependentSuggestion).toMatchObject({
        reason: "Prerequisites are complete.",
        project: { id: project.id },
      });
      expect(
        body.suggestions.map((item: { id: string }) => item.id),
      ).not.toContain(archivedQuest.id);
    } finally {
      const latest = (
        await (await request.get(`/api/projects/${project.id}`)).json()
      ).project;
      if (latest.state !== "archived")
        await request.patch(`/api/projects/${project.id}`, {
          data: { version: latest.version, state: "archived" },
        });
      const latestArchived = (
        await (await request.get(`/api/projects/${archivedProject.id}`)).json()
      ).project;
      if (latestArchived.state !== "archived")
        await request.patch(`/api/projects/${archivedProject.id}`, {
          data: { version: latestArchived.version, state: "archived" },
        });
    }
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
    const sourceResponse = await request.post("/api/library", {
      data: {
        requestId: crypto.randomUUID(),
        text: `M22 source ${crypto.randomUUID()}`,
      },
    });
    const source = (await sourceResponse.json()).item;
    const betaResponse = await request.post(`/api/library/${source.id}/quest`, {
      data: { title: "Beta", projectId: project.id },
    });
    const beta = (await betaResponse.json()).quest;
    const date = uniquePastMonday();
    let target: { id: string; version: number; name: string } | null = null;
    try {
      const initial = await request.get(`/api/weekly-shortlist?date=${date}`);
      const initialBody = await initial.json();
      expect(initialBody.week.version).toBe(0);
      expect(
        initialBody.suggestions.find(
          (suggestion: { id: string }) => suggestion.id === beta.id,
        ),
      ).toMatchObject({
        project: { id: project.id, name: project.name },
        source: { id: source.id, title: source.title, status: "active" },
      });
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
      let saved = (await first.json()).week;
      expect(saved.quests.length).toBeGreaterThan(0);
      expect(saved.quests[0]).toMatchObject({
        project: { id: project.id, name: project.name },
      });
      const stale = simultaneous.find((response) => response.status() === 409)!;
      expect(
        (await stale.json()).week.quests.map((item: { id: string }) => item.id),
      ).toEqual(saved.quests.map((item: { id: string }) => item.id));

      const normalized = await request.put(
        `/api/weekly-shortlist?date=${date}`,
        {
          data: {
            expectedVersion: saved.version,
            questIds: [beta.id, alpha.id],
          },
        },
      );
      expect(normalized.ok()).toBeTruthy();
      saved = (await normalized.json()).week;
      expect(saved.quests.map((item: { id: string }) => item.id)).toEqual([
        beta.id,
        alpha.id,
      ]);
      expect(
        saved.quests.find((item: { id: string }) => item.id === beta.id),
      ).toMatchObject({
        source: { id: source.id, title: source.title, status: "active" },
      });
      const unchangedBeta = (
        await (await request.get(`/api/quests/${beta.id}`)).json()
      ).quest;
      const unchangedAlpha = (
        await (await request.get(`/api/quests/${alpha.id}`)).json()
      ).quest;
      expect(unchangedBeta).toMatchObject({
        status: beta.status,
        version: beta.version,
      });
      expect(unchangedAlpha).toMatchObject({
        status: alpha.status,
        version: alpha.version,
      });
      const latestAlpha = (
        await (await request.get(`/api/quests/${alpha.id}`)).json()
      ).quest;
      expect(latestAlpha.status).toBe("ready");

      const betaBeforeLifecycle = (
        await (await request.get(`/api/quests/${beta.id}`)).json()
      ).quest;
      const completed = await request.patch(`/api/quests/${beta.id}`, {
        data: { version: betaBeforeLifecycle.version, status: "done" },
      });
      expect(completed.ok()).toBeTruthy();
      const completedQuest = (await completed.json()).quest;
      const completedWeek = (
        await (await request.get(`/api/weekly-shortlist?date=${date}`)).json()
      ).week;
      expect(
        completedWeek.quests.find(
          (item: { id: string }) => item.id === beta.id,
        ),
      ).toMatchObject({
        status: "done",
        source: { id: source.id },
        project: { id: project.id },
      });

      const archived = await request.patch(`/api/projects/${project.id}`, {
        data: { version: project.version, state: "archived" },
      });
      expect(archived.ok()).toBeTruthy();
      const archivedProject = (await archived.json()).project;
      const archivedWeek = (
        await (await request.get(`/api/weekly-shortlist?date=${date}`)).json()
      ).week;
      expect(
        archivedWeek.quests.find((item: { id: string }) => item.id === beta.id)
          .project,
      ).toMatchObject({
        id: project.id,
        state: "archived",
      });

      const restored = await request.patch(`/api/projects/${project.id}`, {
        data: { version: archivedProject.version, action: "restore" },
      });
      expect(restored.ok()).toBeTruthy();
      const targetResponse = await request.post("/api/projects", {
        data: {
          requestId: crypto.randomUUID(),
          name: `M22 target ${crypto.randomUUID()}`,
        },
      });
      const createdTarget = (await targetResponse.json()).project;
      target = createdTarget;
      const moved = await request.patch(`/api/quests/${beta.id}`, {
        data: { version: completedQuest.version, projectId: createdTarget.id },
      });
      expect(moved.ok()).toBeTruthy();
      const movedWeek = (
        await (await request.get(`/api/weekly-shortlist?date=${date}`)).json()
      ).week;
      expect(
        movedWeek.quests.find((item: { id: string }) => item.id === beta.id)
          .project,
      ).toMatchObject({
        id: createdTarget.id,
        name: createdTarget.name,
      });
    } finally {
      const latest = (
        await (await request.get(`/api/projects/${project.id}`)).json()
      ).project;
      if (latest.state !== "archived")
        await request.patch(`/api/projects/${project.id}`, {
          data: { version: latest.version, state: "archived" },
        });
      if (target) {
        const latestTarget = (
          await (await request.get(`/api/projects/${target.id}`)).json()
        ).project;
        if (latestTarget.state !== "archived")
          await request.patch(`/api/projects/${target.id}`, {
            data: { version: latestTarget.version, state: "archived" },
          });
      }
    }
  });

  test("reorders with keyboard and preserves a stale draft across two browsers", async ({
    request,
    browser,
    page,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run UI checks on a local database.",
    );
    const projectResponse = await request.post("/api/projects", {
      data: {
        requestId: crypto.randomUUID(),
        name: `M22 UI ${crypto.randomUUID()}`,
      },
    });
    const project = (await projectResponse.json()).project;
    const create = async (title: string) =>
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
    const beta = await create("UI Beta");
    const alpha = await create("UI Alpha");
    const gamma = await create("UI Gamma");
    const descriptor = (quest: typeof beta) => ({
      kind: "task" as const,
      id: quest.id,
      title: quest.title,
      status: quest.status,
      project: { id: project.id, name: project.name, state: "active" },
      source: null,
      followThrough: "remaining" as const,
      blocker: null,
    });
    const remoteSuggestions = [
      {
        ...descriptor(gamma),
        reason: "Ready to start.",
      },
    ];
    let remote = {
      ownerKey: "local" as const,
      weekStart: "2026-01-05",
      version: 1,
      items: [descriptor(beta), descriptor(alpha)],
      quests: [descriptor(beta), descriptor(alpha)],
    };
    const previousRemote = {
      ownerKey: "local" as const,
      weekStart: "2025-12-29",
      version: 1,
      items: [descriptor(gamma)],
      quests: [descriptor(gamma)],
    };
    let holdRefresh = false;
    const refresh = Promise.withResolvers<void>();
    const installWeeklyMock = async (target: typeof page) => {
      await target.route("**/api/weekly-shortlist**", async (route) => {
        if (route.request().method() === "GET") {
          if (holdRefresh) await refresh.promise;
          await route.fulfill({
            json: {
              week: remote,
              previousWeek: previousRemote,
              suggestions: remoteSuggestions,
            },
          });
          return;
        }
        const body = JSON.parse(route.request().postData() ?? "{}");
        if (body.expectedVersion !== remote.version) {
          await route.fulfill({
            status: 409,
            json: {
              error: "changed",
              week: remote,
              previousWeek: previousRemote,
              suggestions: remoteSuggestions,
            },
          });
          return;
        }
        remote = {
          ...remote,
          version: remote.version + 1,
          items: body.items.map((item: { id: string }) =>
            [descriptor(beta), descriptor(alpha)].find(
              (quest) => quest.id === item.id,
            ),
          ),
        };
        remote.quests = remote.items;
        await route.fulfill({
          json: {
            week: remote,
            previousWeek: previousRemote,
            suggestions: remoteSuggestions,
          },
        });
      });
    };
    const secondContext = await browser.newContext({
      baseURL,
      viewport: page.viewportSize(),
    });
    const second = await secondContext.newPage();
    const firstWeek = page.getByRole("region", { name: "Weekly list" });
    const secondWeek = second.getByRole("region", { name: "Weekly list" });
    await installWeeklyMock(page);
    await installWeeklyMock(second);
    try {
      await second.goto("/");
      await second
        .getByRole("button", { name: "Edit week", exact: true })
        .click();
      await expect(secondWeek).toBeVisible();
      await page.goto("/");
      await page
        .getByRole("button", { name: "Edit week", exact: true })
        .click();
      await expect(firstWeek).toBeVisible();
      await expect(secondWeek).toBeVisible();
      await expect(
        secondWeek.getByRole("button", { name: "Add UI Gamma", exact: true }),
      ).toBeVisible();
      const firstMove = firstWeek
        .getByRole("button", { name: "Move down" })
        .first();
      await firstMove.focus();
      await firstMove.press("Enter");
      await expect(
        firstWeek.locator(".weekly-shortlist-list").getByRole("link").first(),
      ).toHaveText("UI Alpha");
      await firstWeek.getByRole("button", { name: "Save list" }).click();
      await expect(firstWeek.getByText("Weekly list saved.")).toHaveAttribute(
        "role",
        "status",
      );

      await secondWeek.getByRole("button", { name: "Remove" }).last().click();
      await secondWeek.getByRole("button", { name: "Save list" }).click();
      await expect(secondWeek.getByRole("alert")).toContainText(
        "This week changed elsewhere. Review your edits against the latest saved list before saving.",
      );
      await expect(
        secondWeek.getByRole("button", { name: "Add UI Gamma", exact: true }),
      ).toBeVisible();
      await expect(
        secondWeek.getByRole("link", { name: "UI Beta", exact: true }),
      ).toBeVisible();
      await expect(
        secondWeek.getByRole("link", { name: "UI Alpha", exact: true }),
      ).toBeVisible();
      const conflict = secondWeek.getByRole("region", {
        name: "Conflicting weekly edits",
      });
      await expect(
        conflict.getByText(/UI Alpha · Saved position 1/),
      ).toBeVisible();
      await conflict.getByRole("button", { name: "Reapply removal" }).click();
      await expect(
        secondWeek.getByRole("link", { name: "UI Alpha", exact: true }),
      ).toHaveCount(0);
      await expect(secondWeek.getByText("Saved version 2")).toBeVisible();

      holdRefresh = true;
      await secondWeek.getByRole("button", { name: "Refresh" }).click();
      await expect(secondWeek.getByText("Loading weekly list…")).toBeVisible();
      await expect(
        secondWeek.getByRole("button", { name: "Save list" }),
      ).toBeDisabled();
      refresh.resolve();
      await expect(secondWeek.getByRole("alert")).toContainText(
        "Your draft is preserved",
      );

      remote = { ...remote, items: [], quests: [] };
      await second.reload();
      await second
        .getByRole("button", { name: "Edit week", exact: true })
        .click();
      const carry = second.getByRole("button", {
        name: "Carry forward last week",
      });
      await expect(carry).toBeVisible();
      await carry.click();
      await expect(
        secondWeek.getByRole("link", { name: "UI Gamma", exact: true }),
      ).toBeVisible();
    } finally {
      refresh.resolve();
      await second.close();
      await secondContext.close();
      const latest = (
        await (await request.get(`/api/projects/${project.id}`)).json()
      ).project;
      if (latest.state !== "archived")
        await request.patch(`/api/projects/${project.id}`, {
          data: { version: latest.version, state: "archived" },
        });
    }
  });
});
