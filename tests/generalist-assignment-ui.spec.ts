import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

const generalist = {
  id: "generalist",
  model: "opencode-go/deepseek-v4.1-flash",
  version: "1.19.3",
  fingerprint: "a".repeat(64),
};
const hostedHarness = {
  id: "opencode-go",
  name: "OpenCode Go",
  simulated: false,
  capabilities: ["read_library", "write_draft"],
  features: {
    continuation: false,
    toolApprovals: false,
    simulatedApproval: false,
  },
  available: true,
  model: generalist.model,
  version: generalist.version,
  generalist,
};

function fixtureReady(baseURL: string | undefined) {
  return Boolean(
    isLocalTestTarget(baseURL) &&
    process.env.TEST_DATABASE_URL &&
    process.env.TEST_DATABASE_URL === process.env.DATABASE_URL,
  );
}

test.describe("Generalist assignment dialog", () => {
  test.describe.configure({ mode: "serial" });

  test("reviews automatically attached context and starts on desktop and phone", async ({
    baseURL,
    page,
    request,
  }) => {
    test.skip(!fixtureReady(baseURL), "Use the disposable local database.");
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const projectId = crypto.randomUUID();
    const questGroupId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();
    const questId = crypto.randomUUID();
    const unavailableQuestId = crypto.randomUUID();
    const oldRunId = crypto.randomUUID();
    const title = `Generalist assignment ${questId.slice(0, 8)}`;
    let startBody: Record<string, unknown> | null = null;
    try {
      const [agent] = await sql`
        SELECT id,role,instructions,specialties FROM agents WHERE template_id='scout'
      `;
      await sql`INSERT INTO projects(id,request_id,name,description,state,created_at,updated_at)
        VALUES(${projectId},${crypto.randomUUID()},${`Generalist project ${questId}`},'Project instructions.','active',now(),now())`;
      await sql`INSERT INTO quest_groups(id,request_id,project_id,title,notes,created_at,updated_at)
        VALUES(${questGroupId},${crypto.randomUUID()},${projectId},'Packaging quest','Quest milestones.',now(),now())`;
      await sql`INSERT INTO content_items(id,request_id,kind,title,body,status,created_at,updated_at,captured_at)
        VALUES(${sourceId},${crypto.randomUUID()},'Note','Packaging notes','An automatically attached reference.','active',now(),now(),now())`;
      await sql`INSERT INTO quests(id,request_id,project_id,quest_group_id,source_item_id,title,notes,status,created_at,updated_at)
        VALUES(${questId},${crypto.randomUUID()},${projectId},${questGroupId},${sourceId},${title},'Assignment notes.','ready',now(),now()),
          (${unavailableQuestId},${crypto.randomUUID()},${projectId},NULL,NULL,${`Unavailable ${questId}`},'Unavailable notes.','ready',now(),now())`;
      await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,scope,status,adapter_id,
        cleanup_pending,error_message,next_step_at
      ) VALUES(
        ${oldRunId},${questId},${agent.id},${crypto.randomUUID()},'draft',
        ${sql.json({
          goal: "Retry an old assignment.",
          questTitle: title,
          questNotes: "Legacy notes.",
          items: [],
          capabilityIds: ["write_draft"],
          companion: {
            name: "Legacy Scout",
            role: agent.role,
            instructions: agent.instructions,
            specialties: agent.specialties,
          },
        })},'blocked','opencode-go',false,'Legacy attempt stopped.',now()
      )`;
      await sql`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id)
        VALUES(${crypto.randomUUID()},${oldRunId},1,'run_blocked',${sql.json({ reason: "Legacy attempt stopped." })},${crypto.randomUUID()})`;
      await sql`INSERT INTO worker_heartbeat(id,checked_at,harnesses)
        VALUES(1,now(),${sql.json([hostedHarness])})
        ON CONFLICT (id) DO UPDATE SET checked_at=EXCLUDED.checked_at,harnesses=EXCLUDED.harnesses`;

      const path = `/api/quests/${questId}/runs`;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        startBody = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ run: { id: crypto.randomUUID() } }),
        });
      });
      await page.goto(`/tasks/${questId}`);
      await page.getByRole("button", { name: "Assign to Generalist" }).click();
      const dialog = page.getByRole("dialog", { name: "Assign to Generalist" });
      await expect(dialog.getByLabel("Companion")).toHaveCount(0);
      await expect(dialog.getByLabel("Execution harness")).toHaveCount(0);
      await expect(dialog.getByText("Auto", { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole("checkbox")).toHaveCount(0);
      await expect(dialog.getByRole("radio")).toHaveCount(0);
      await expect(dialog.getByText("Packaging notes")).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Start" })).toHaveCount(
        0,
      );
      await dialog.getByLabel("Goal").fill("Draft the project update.");
      const preflight = page.waitForRequest(
        (request) =>
          request.url().endsWith(`${path}/preflight`) &&
          request.method() === "POST",
      );
      await dialog.getByRole("button", { name: "Review assignment" }).click();
      const body = (await preflight).postDataJSON() as Record<string, unknown>;
      expect(body).toMatchObject({
        selection: "generalist",
        goal: "Draft the project update.",
      });
      for (const field of [
        "agentId",
        "harnessId",
        "includeQuestNotes",
        "context",
        "items",
        "priorArtifactMode",
      ])
        expect(body).not.toHaveProperty(field);
      await expect(
        dialog.getByRole("heading", { name: "Review assignment" }),
      ).toBeFocused();
      await expect(dialog.getByText(/shortened or omitted/)).toHaveCount(0);
      await expect(
        dialog.getByText("Assignment notes.", { exact: true }),
      ).toBeHidden();
      await dialog
        .getByText("Attached context", { exact: true })
        .press("Enter");
      for (const text of [
        "Assignment notes.",
        "Quest milestones.",
        "Project instructions.",
        "An automatically attached reference.",
        "Task delegation prompt",
      ]) {
        await expect(dialog.getByText(text, { exact: true })).toBeVisible();
      }
      expect(
        (await new AxeBuilder({ page }).include(".simulation-form").analyze())
          .violations,
      ).toEqual([]);
      await dialog.getByRole("button", { name: "Edit assignment" }).click();
      await expect(
        dialog.getByRole("button", { name: "Review assignment" }),
      ).toBeFocused();
      await dialog.getByRole("button", { name: "Review assignment" }).click();
      await expect(
        dialog.getByRole("heading", { name: "Review assignment" }),
      ).toBeFocused();
      expect(startBody).toBeNull();
      await dialog.getByRole("button", { name: "Start", exact: true }).click();
      await expect.poll(() => startBody).not.toBeNull();
      const confirmedStart = startBody as unknown as Record<string, unknown>;
      expect(confirmedStart).toMatchObject({
        selection: "generalist",
        goal: "Draft the project update.",
      });
      expect(confirmedStart.preflightFingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(confirmedStart).not.toHaveProperty("items");

      const unavailableResponse = await request.get(
        `/api/quests/${unavailableQuestId}/runs`,
      );
      const unavailablePayload = await unavailableResponse.json();
      delete unavailablePayload.options.generalist;
      unavailablePayload.options.unavailableReason =
        "The Generalist runner is offline.";
      await page.route(
        `**/api/quests/${unavailableQuestId}/runs`,
        async (route) => {
          if (route.request().method() !== "GET") return route.continue();
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(unavailablePayload),
          });
        },
      );
      await page.goto(`/tasks/${unavailableQuestId}`);
      await page.getByRole("button", { name: "Assign to Generalist" }).click();
      const unavailable = page.getByRole("dialog", {
        name: "Assign to Generalist",
      });
      await expect(
        unavailable.getByText("The Generalist runner is offline.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        unavailable.getByRole("button", { name: "Review assignment" }),
      ).toBeDisabled();
      await expect(unavailable.getByText("Auto", { exact: true })).toHaveCount(
        0,
      );
      await page.keyboard.press("Escape");

      await page.goto(`/runs/${oldRunId}`);
      await expect(
        page.getByRole("button", { name: "Retry execution" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Retry execution" }).click();
      const retry = page.getByRole("dialog", { name: "Assign to Generalist" });
      await expect(retry.getByLabel("Goal")).toHaveValue(
        "Retry an old assignment.",
      );
      await expect(
        retry.getByText("Legacy Scout", { exact: true }),
      ).toHaveCount(0);
      await expect(retry.getByRole("checkbox")).toHaveCount(0);
      await page.keyboard.press("Escape");
    } finally {
      await sql`DELETE FROM quests WHERE id IN (${questId},${unavailableQuestId})`;
      await sql`DELETE FROM content_items WHERE id=${sourceId}`;
      await sql`DELETE FROM quest_groups WHERE id=${questGroupId}`;
      await sql`DELETE FROM projects WHERE id=${projectId}`;
      await sql.end();
    }
  });
});
