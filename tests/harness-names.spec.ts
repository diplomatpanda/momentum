import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { BUILT_IN_HARNESSES, getHarnessName } from "../lib/harness";

const builtInNames = BUILT_IN_HARNESSES.map(
  ({ id, name }) => [id, name] as const,
);
const harnessCases = [...builtInNames, ["constructor", "constructor"] as const];

function localDb(
  baseURL: string | undefined,
  testInfo: { project: { name: string } },
) {
  return (
    testInfo.project.name === "desktop" &&
    Boolean(process.env.TEST_DATABASE_URL) &&
    Boolean(baseURL) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL!).hostname)
  );
}

test.describe("harness names", () => {
  for (const [id, name] of builtInNames) {
    test(`resolves ${id} through the shared descriptor reader`, () => {
      expect(getHarnessName(id)).toBe(name);
    });
  }

  for (const id of ["future-harness", "constructor"]) {
    test(`preserves unknown harness ID ${id}`, () => {
      expect(getHarnessName(id)).toBe(id);
    });
  }

  test("all actual run readers preserve descriptor names and raw IDs", async ({
    baseURL,
    page,
    request,
  }, testInfo) => {
    test.skip(
      !localDb(baseURL, testInfo),
      "Use the disposable local database from the desktop test project.",
    );
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const projectId = crypto.randomUUID();
    const questId = crypto.randomUUID();
    const itemId = crypto.randomUUID();
    const fixtureLabel = "Harness reader " + crypto.randomUUID().slice(0, 8);
    try {
      await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
        VALUES(${projectId},${crypto.randomUUID()},${fixtureLabel},'active',now(),now())`;
      await sql`INSERT INTO quests(id,request_id,project_id,title,status,created_at,updated_at)
        VALUES(${questId},${crypto.randomUUID()},${projectId},${fixtureLabel + " quest"},'ready',now(),now())`;
      const [agent] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO content_items(id,request_id,kind,title,body,captured_at,created_at,updated_at)
        VALUES(${itemId},${crypto.randomUUID()},'Note',${fixtureLabel + " item"},'Synthetic reader fixture',now(),now(),now())`;

      for (const [harnessId, harnessName] of harnessCases) {
        const runId = crypto.randomUUID();
        await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,status,scope,adapter_id,run_kind,review_state,finished_at)
          VALUES(${runId},${questId},${agent.id},${crypto.randomUUID()},'draft','completed',${sql.json(
            {
              questTitle: "Harness reader quest",
              goal: "Reader fixture",
            },
          )},${harnessId},'quest','discarded',now())`;
        const detail = await request.get(`/api/runs/${runId}`);
        expect(detail.ok(), await detail.text()).toBeTruthy();
        expect((await detail.json()).run).toMatchObject({
          harnessId,
          harnessName,
        });

        const enrichmentRunId = crypto.randomUUID();
        await sql`INSERT INTO agent_runs(id,agent_id,request_id,scenario,status,scope,adapter_id,run_kind,content_item_id,review_state,finished_at)
          VALUES(${enrichmentRunId},${agent.id},${crypto.randomUUID()},'draft','completed',${sql.json({ goal: "Library enrichment" })},${harnessId},'library_enrichment',${itemId},'discarded',now())`;
        const enrichment = await request.get(`/api/runs/${enrichmentRunId}`);
        expect(enrichment.ok(), await enrichment.text()).toBeTruthy();
        expect((await enrichment.json()).run).toMatchObject({
          harnessId,
          harnessName,
        });
      }

      await page.goto("/runs?lane=history");
      for (const [, harnessName] of harnessCases) {
        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: fixtureLabel })
            .filter({
              has: page.getByText(harnessName, { exact: true }),
            }),
        ).toHaveCount(2);
      }

      const optionsResponse = await request.get(`/api/quests/${questId}/runs`);
      expect(optionsResponse.ok(), await optionsResponse.text()).toBeTruthy();
      const options = (await optionsResponse.json()).options as {
        harnesses: { id: string; available: boolean }[];
      };
      const codex = options.harnesses.find(({ id }) => id === "codex");
      expect(codex).toMatchObject({ id: "codex", available: false });
    } finally {
      await sql`DELETE FROM quests WHERE id=${questId}`;
      await sql`DELETE FROM projects WHERE id=${projectId}`;
      await sql`DELETE FROM content_items WHERE id=${itemId}`;
      await sql.end();
    }
  });
});
