import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);

function shouldHideRelevanceSuggestion(input) {
  if (input.storedFingerprint !== input.currentFingerprint) return false;
  if (input.decision === "kept") return true;
  return Date.parse(input.cooldownUntil) > Date.parse(input.asOf);
}

async function saveDecision(sql, input) {
  await sql`
    INSERT INTO discover_relevance_decisions
      (signal_id, request_id, decision, evidence_fingerprint, cooldown_until, updated_at)
    VALUES (
      ${input.signalId}, ${input.requestId}, ${input.decision}, ${input.fingerprint},
      CASE
        WHEN ${input.decision}='snoozed' THEN now() + interval '7 days'
        WHEN ${input.decision}='dismissed' THEN now() + interval '30 days'
        ELSE NULL
      END,
      now()
    )
    ON CONFLICT (owner_key, signal_id) DO UPDATE SET
      request_id=EXCLUDED.request_id,
      decision=EXCLUDED.decision,
      evidence_fingerprint=EXCLUDED.evidence_fingerprint,
      cooldown_until=EXCLUDED.cooldown_until,
      updated_at=now()
    WHERE discover_relevance_decisions.request_id <> EXCLUDED.request_id
      AND (discover_relevance_decisions.decision <> 'kept' OR EXCLUDED.decision='kept')
  `;
}

test(
  "M19 relevance decisions scope to the local owner and replay one receipt",
  { skip: !canUseDatabase },
  async () => {
    const database = await createDisposableDatabase("momentum_m19_decisions");
    const previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = database.url;
    try {
      const signalId = `signal|shared_tag|tag:garden|library:${randomUUID()}|library:${randomUUID()}`;
      const requestId = randomUUID();
      await saveDecision(database.sql, {
        signalId,
        requestId,
        decision: "kept",
        fingerprint: "source-v1",
      });
      await saveDecision(database.sql, {
        signalId,
        requestId,
        decision: "dismissed",
        fingerprint: "source-v2",
      });
      const [row] = await database.sql`
        SELECT owner_key, signal_id, request_id, decision, evidence_fingerprint,
               cooldown_until
        FROM discover_relevance_decisions
        WHERE signal_id=${signalId}
      `;
      assert.equal(row.owner_key, "local");
      assert.equal(row.request_id, requestId);
      assert.equal(row.decision, "kept");
      assert.equal(row.evidence_fingerprint, "source-v1");
      assert.equal(row.cooldown_until, null);
    } finally {
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
      await database.close();
    }
  },
);

test(
  "M19 relevance decisions apply snooze and dismiss cooldowns",
  { skip: !canUseDatabase },
  async () => {
    const database = await createDisposableDatabase("momentum_m19_cooldown");
    const previousDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = database.url;
    try {
      const snoozed = `snoozed|${randomUUID()}`;
      const dismissed = `dismissed|${randomUUID()}`;
      await saveDecision(database.sql, {
        signalId: snoozed,
        decision: "snoozed",
        fingerprint: "source-v1",
        requestId: randomUUID(),
      });
      await saveDecision(database.sql, {
        signalId: dismissed,
        decision: "dismissed",
        fingerprint: "source-v1",
        requestId: randomUUID(),
      });
      const rows = await database.sql`
        SELECT signal_id, decision, cooldown_until
        FROM discover_relevance_decisions
        WHERE signal_id IN (${snoozed}, ${dismissed})
        ORDER BY signal_id
      `;
      assert.equal(rows.length, 2);
      for (const row of rows) {
        assert.ok(row.cooldown_until instanceof Date);
        assert.equal(
          shouldHideRelevanceSuggestion({
            decision: row.decision,
            cooldownUntil: row.cooldown_until.toISOString(),
            storedFingerprint: "source-v1",
            currentFingerprint: "source-v1",
            asOf: new Date().toISOString(),
          }),
          true,
        );
      }
    } finally {
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
      await database.close();
    }
  },
);
