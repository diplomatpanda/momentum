import { expect, test } from "@playwright/test";
import postgres from "postgres";

test.describe("mobile run review recovery", () => {
  test("shows the draft before review actions and reconciles a lost command", async ({
    page,
    baseURL,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "phone" ||
        !baseURL ||
        new URL(baseURL).hostname !== "127.0.0.1" ||
        !process.env.TEST_DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Use a disposable local database.",
    );

    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const projectId = crypto.randomUUID();
    const questId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const questTitle = `Mobile review ${runId}`;
    const body = `A long synthetic draft for ${runId}.`;
    try {
      const [agent] = await sql`SELECT id,name,role,instructions,specialties
        FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
        VALUES(${projectId},${crypto.randomUUID()},${`Review project ${runId}`},'active',now(),now())`;
      await sql`INSERT INTO quests(id,request_id,project_id,title,notes,status,created_at,updated_at)
        VALUES(${questId},${crypto.randomUUID()},${projectId},${questTitle},'Synthetic review notes','review',now(),now())`;
      await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,finished_at
      ) VALUES(
        ${runId},${questId},${agent.id},${crypto.randomUUID()},'draft','completed','pending',
        ${sql.json({
          goal: "Review a mobile draft",
          questTitle,
          questNotes: "Synthetic review notes",
          items: [],
          capabilityIds: ["write_draft"],
          companion: {
            name: agent.name,
            role: agent.role,
            instructions: agent.instructions,
            specialties: agent.specialties,
          },
        })},'mock',now()
      )`;
      await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
        VALUES(${crypto.randomUUID()},${runId},${body},'mobile-checksum')`;

      await page.goto("/runs");
      const row = page.getByRole("listitem").filter({ hasText: questTitle });
      await row.getByRole("link", { name: "Review result" }).click();
      const draft = page.getByRole("heading", { name: "Draft to review" });
      const accept = page.getByRole("button", { name: "Accept result" });
      await expect(draft).toBeInViewport();
      await expect(
        page.locator(".simulation-artifact").first(),
      ).toBeInViewport();
      expect(
        await page.evaluate(() => {
          const heading = document.getElementById("review-draft-title");
          const action = [...document.querySelectorAll("button")].find(
            (button) => button.textContent?.includes("Accept result"),
          );
          return (
            !!heading &&
            !!action &&
            Boolean(
              heading.compareDocumentPosition(action) &
              Node.DOCUMENT_POSITION_FOLLOWING,
            )
          );
        }),
      ).toBeTruthy();

      let getCount = 0;
      let postCount = 0;
      await page.route(`**/api/runs/${runId}/commands`, async (route) => {
        postCount++;
        if (postCount === 2) expect((await route.fetch()).ok()).toBe(true);
        await route.abort("connectionreset");
      });
      await page.route(`**/api/runs/${runId}`, async (route) => {
        getCount += 1;
        if (getCount === 1) return route.abort("connectionreset");
        return route.continue();
      });
      await accept.click();
      await expect(
        page.getByRole("button", { name: "Check status" }),
      ).toBeVisible();
      await expect(accept).toBeDisabled();
      await page.getByRole("button", { name: "Check status" }).click();
      await expect(accept).toBeEnabled();
      await expect(
        page.getByText("Completed awaiting review", { exact: true }),
      ).toBeVisible();
      expect(getCount).toBe(2);
      expect(postCount).toBe(1);
      await accept.click();
      await expect(accept).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(/\/runs$/);
      await expect(row).toHaveCount(0);
      expect(postCount).toBe(2);
      const [quest] = await sql`SELECT status FROM quests WHERE id=${questId}`;
      expect(quest.status).toBe("done");
    } finally {
      await sql`DELETE FROM quests WHERE id=${questId}`;
      await sql`DELETE FROM projects WHERE id=${projectId}`;
      await sql.end();
    }
  });
});
