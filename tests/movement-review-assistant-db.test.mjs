import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

test(
  "Review assistant requires its exact active item and scopes a follow-up to its prior answer",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_review_guide",
      async ({ sql, url }) => {
        const oldDatabase = process.env.DATABASE_URL;
        const oldFlag = process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE;
        process.env.DATABASE_URL = url;
        process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = "1";
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          fsCache: false,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const { getDb } = await jiti.import("../lib/db/client.ts");
        try {
          const { captureMovementReview, getMovementReviewByContentId } =
            await jiti.import("../lib/db/movement-review.ts");
          const {
            getMovementReviewAssistantPreflight,
            submitMovementReviewAssistant,
          } = await jiti.import("../lib/db/movement-review-assistant.ts");
          const { getLiveMovementDetail } = await jiti.import(
            "../lib/db/movement-live.ts",
          );
          const { parseScope, scopedPermissions } =
            await jiti.import("../worker/scope.ts");
          const { OPENCODE_GO_HARNESS, OPENCODE_GO_MODEL } =
            await jiti.import("../lib/harness.ts");
          await sql`INSERT INTO worker_heartbeat(id,checked_at,status,harnesses)
          VALUES(1,now(),'idle',${sql.json([
            {
              ...OPENCODE_GO_HARNESS,
              available: true,
              version: "fixture.1",
              model: OPENCODE_GO_MODEL,
            },
          ])})`;

          const capture = async (text) => {
            const result = await captureMovementReview({
              requestId: randomUUID(),
              text,
            });
            return getMovementReviewByContentId(result.item.id);
          };
          const previewUrl = "https://example.test/seeds";
          const excerpt =
            "Synthetic review item: the blue seeds need sunlight. " +
            previewUrl;
          const pageExcerpt =
            "The synthetic seed page recommends two hours of sunlight.";
          const previewSha = createHash("sha256")
            .update(pageExcerpt)
            .digest("hex");
          const review = await capture(excerpt);
          const privateReview = await capture(
            "Unrelated synthetic private text.",
          );
          await sql`INSERT INTO library_item_previews
            (item_id,request_id,source_url,final_url,title,excerpt,status,content_sha256,fetched_at)
            VALUES(${review.contentItemId},${randomUUID()},${previewUrl},${previewUrl},'Synthetic seed page',
              ${pageExcerpt},'ready',${previewSha},now())`;
          const input = {
            requestId: randomUUID(),
            destination: "opencode",
            question: "What does the sample say?",
            reviewReaderPreview: { contentSha256: previewSha },
          };
          const prepared = await getMovementReviewAssistantPreflight(
            review.id,
            {
              ...input,
              sources: [{ kind: "library", id: privateReview.contentItemId }],
              people: { personId: randomUUID() },
            },
          );
          assert.equal(prepared.preflight.destination.available, true);
          assert.equal(prepared.preflight.sources.length, 1);
          assert.equal(
            prepared.disclosure.data.readerPreview.contentSha256,
            previewSha,
          );
          const send = {
            ...input,
            preflightFingerprint: prepared.preflight.fingerprint,
          };
          const submitted = await submitMovementReviewAssistant(
            review.id,
            send,
          );
          assert.equal(
            (await submitMovementReviewAssistant(review.id, send)).run.id,
            submitted.run.id,
          );
          assert.equal(await getLiveMovementDetail(submitted.run.id), null);

          const [run] =
            await sql`SELECT * FROM agent_runs WHERE id=${submitted.run.id}`;
          const scope = parseScope(run.scope);
          assert.ok(scope);
          assert.equal(
            JSON.stringify(scope).includes("Unrelated synthetic private text."),
            false,
          );
          assert.equal(scope.guideSources[0].body, excerpt);
          assert.ok(scope.questNotes.includes(pageExcerpt));
          const check = () =>
            sql.begin((tx) =>
              scopedPermissions(
                tx,
                run,
                scope,
                null,
                OPENCODE_GO_HARNESS.capabilities,
              ),
            );
          assert.equal(await check(), null);
          await sql`UPDATE library_item_previews SET excerpt='Changed unchecked preview'
            WHERE item_id=${review.contentItemId}`;
          assert.match(await check(), /approved Review reader preview changed/);
          await sql`UPDATE library_item_previews SET excerpt=${pageExcerpt}
            WHERE item_id=${review.contentItemId}`;
          await sql`UPDATE content_items SET version=version+1 WHERE id=${review.contentItemId}`;
          assert.match(await check(), /changed|stale/);

          const answer = "The sample says the blue seeds need sunlight.";
          const checksum = createHash("sha256").update(answer).digest("hex");
          await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
          VALUES(${randomUUID()},${run.id},${answer},${checksum})`;
          await sql`UPDATE agent_runs SET status='completed',review_state='pending',finished_at=now()
          WHERE id=${run.id}`;
          const followUp = {
            requestId: randomUUID(),
            destination: "opencode",
            question: "Make that shorter.",
            previousRunId: run.id,
          };
          await assert.rejects(
            getMovementReviewAssistantPreflight(privateReview.id, followUp),
            /not for this Review item/,
          );
          const next = await getMovementReviewAssistantPreflight(
            review.id,
            followUp,
          );
          assert.equal(next.disclosure.data.followUp.previousAnswer, answer);
          const sent = await submitMovementReviewAssistant(review.id, {
            ...followUp,
            preflightFingerprint: next.preflight.fingerprint,
          });
          const [stored] =
            await sql`SELECT previous_run_id,scope FROM agent_runs WHERE id=${sent.run.id}`;
          assert.equal(stored.previous_run_id, run.id);
          assert.ok(stored.scope.questNotes.includes(answer));
          const [prior] =
            await sql`SELECT review_state FROM agent_runs WHERE id=${run.id}`;
          assert.equal(prior.review_state, "pending");
        } finally {
          await getDb().sql.end({ timeout: 5 });
          if (oldDatabase === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = oldDatabase;
          if (oldFlag === undefined)
            delete process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE;
          else process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = oldFlag;
        }
      },
    );
  },
);
