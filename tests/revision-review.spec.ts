import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test("compares immutable drafts and follows a citation to the supplied source version", async ({
  baseURL,
  page,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const questId = crypto.randomUUID();
  const previousId = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const sourceId = crypto.randomUUID();
  const versionOne = "Inventory showed 12 spare brushes.";
  const versionTwo = "Inventory now shows 8 spare brushes.";
  const feedback = "Mention the exact saved count.";
  const original = "There are spare brushes [source 1].";
  const revised =
    "There were 12 spare brushes [source 1]. [source 9] is unavailable.";
  try {
    const [agent] =
      await sql`SELECT id,name,role,instructions,specialties FROM agents WHERE template_id='scout'`;
    const scope = {
      goal: "Summarize the inventory.",
      questTitle: "Review a revision",
      questNotes: null,
      items: [
        { id: sourceId, version: 1, title: "Inventory", body: versionOne },
      ],
      capabilityIds: ["write_draft", "read_library"],
      companion: {
        name: agent.name,
        role: agent.role,
        instructions: agent.instructions,
        specialties: agent.specialties,
      },
    };
    await sql`INSERT INTO content_items(id,request_id,kind,title,body,status,version,captured_at,created_at,updated_at)
      VALUES(${sourceId},${crypto.randomUUID()},'Note','Inventory updated',${versionTwo},'archived',2,now(),now(),now())`;
    await sql`INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
      VALUES(${questId},${crypto.randomUUID()},${scope.questTitle},'review',now(),now())`;
    await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,status,review_state,scope,adapter_id,finished_at)
      VALUES(${previousId},${questId},${agent.id},${crypto.randomUUID()},'draft','completed','changes_requested',${sql.json(scope)},'mock',now())`;
    await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,previous_run_id,scenario,status,review_state,scope,adapter_id,model,finished_at)
      VALUES(${revisionId},${questId},${agent.id},${crypto.randomUUID()},${previousId},'draft','completed','pending',${sql.json(scope)},'opencode','fixture/model',now())`;
    await sql`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id)
      VALUES(${crypto.randomUUID()},${previousId},1,'changes_requested',${sql.json({ command: "revise", note: feedback, resultRunId: revisionId })},${crypto.randomUUID()})`;
    await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
      VALUES(${crypto.randomUUID()},${previousId},${original},'original-checksum'),(${crypto.randomUUID()},${revisionId},${revised},'revision-checksum')`;

    await sql`UPDATE agent_runs SET created_at=now()-interval '3 minutes',started_at=now()-interval '2 minutes',finished_at=now() WHERE id=${revisionId}`;
    await page.goto(`/runs/${revisionId}`);
    await expect(
      page.getByRole("heading", { name: "Compare revision" }),
    ).toBeVisible();
    await expect(page.getByText(feedback, { exact: true })).toBeVisible();
    await expect(
      page.getByText(/Queued for 60s.*Executed for 120s/),
    ).toBeVisible();
    const artifactFirst = page.locator(".simulation-artifact-first");
    await expect(artifactFirst).toBeVisible();
    expect(
      await page.locator(".simulation-run-panel").evaluate((panel) => {
        const artifact = panel.querySelector(".simulation-artifact-first");
        const decisions = panel.querySelector(".sticky-decision-bar");
        return Boolean(
          artifact &&
          decisions &&
          artifact.compareDocumentPosition(decisions) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("artifact-first-desktop.png"),
      fullPage: false,
    });
    for (const viewport of [
      { width: 320, height: 740 },
      { width: 393, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.reload();
      await expect(artifactFirst).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(
          `artifact-first-${viewport.width}x${viewport.height}.png`,
        ),
        fullPage: false,
      });
      const firstLine = await page
        .locator(".simulation-artifact")
        .first()
        .boundingBox();
      expect(firstLine).not.toBeNull();
      expect(firstLine!.y + 24).toBeLessThanOrEqual(viewport.height);
    }
    await page.getByText("Changed passages", { exact: true }).click();
    await expect(page.locator(".simulation-artifact ins")).toContainText("12");
    await expect(page.locator(".simulation-artifact del")).toContainText("are");
    const before = page.getByRole("region", { name: "Original draft" });
    const after = page.getByRole("region", { name: "Revised draft" });
    const originalDisclosure = page.getByTestId("original-draft-disclosure");
    await expect(originalDisclosure).not.toHaveAttribute("open", "");
    await originalDisclosure.locator("summary").click();
    await expect(originalDisclosure).toHaveAttribute("open", "");
    await expect(before.locator(".simulation-artifact")).toHaveText(original);
    await expect(after.locator(".simulation-artifact")).toHaveText(revised);
    await expect(before.getByText(/Changes requested/)).toBeVisible();
    await expect(after.getByText(/fixture\/model/)).toBeVisible();
    await expect(
      after.getByText(/Unrecognized citations.*\[source 9\]/),
    ).toBeVisible();
    await after.getByRole("link", { name: "[source 1]" }).click();
    await expect(page).toHaveURL(new RegExp(`#${revisionId}-source-1$`));
    await expect(after.getByText(versionOne, { exact: true })).toBeVisible();
    await expect(page.getByText(versionTwo, { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 844 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze()
      ).violations,
    ).toEqual([]);

    await page.getByRole("button", { name: "Accept result" }).click();
    await expect(after.getByText(/Accepted/)).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open next waiting draft" }).first(),
    ).toHaveAttribute("href", /lane=review.*next=1/);
    await page.reload();
    await expect(after.getByText(/Accepted/)).toBeVisible();
    await expect(before.locator(".simulation-artifact")).toHaveText(original);
    expect(
      await sql`SELECT id FROM run_events WHERE run_id=${revisionId} AND type='accepted'`,
    ).toHaveLength(1);
  } finally {
    try {
      await sql`DELETE FROM quests WHERE id=${questId}`;
      await sql`DELETE FROM content_items WHERE id=${sourceId}`;
    } finally {
      await sql.end();
    }
  }
});
