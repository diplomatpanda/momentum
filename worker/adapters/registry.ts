import {
  CODEX_HARNESS,
  CODEX_WORKSTATION_MODEL,
  CURSOR_HARNESS,
  CURSOR_WORKSTATION_MODEL,
  OPENCODE_GO_MODEL,
  OPENCODE_HARNESS,
  isHarnessId,
  type HarnessOption,
} from "../../lib/harness";
import type { Sql } from "postgres";
import { isRunnerId } from "../../lib/workstation-relay";
import type { HarnessAdapter } from "./contract";
import { MockAdapter } from "./mock";
import { OpenCodeAdapter } from "./opencode";
import { WorkstationAdapter } from "./workstation";

export class HarnessRegistry {
  private readonly adapters = new Map<string, HarnessAdapter>();
  private options: HarnessOption[] = [];

  constructor(adapters: HarnessAdapter[]) {
    for (const adapter of adapters) {
      const { id, features } = adapter.descriptor;
      if (
        !isHarnessId(id) ||
        this.adapters.has(id) ||
        features.continuation !== Boolean(adapter.continueSession) ||
        features.toolApprovals !== Boolean(adapter.respondToApproval)
      )
        throw new Error("Invalid or duplicate harness registration.");
      this.adapters.set(id, adapter);
    }
  }

  get(id: string) {
    return this.adapters.get(id);
  }

  async refresh() {
    const checked = await Promise.all(
      Array.from(
        this.adapters.values(),
        async (adapter): Promise<HarnessOption> => {
          try {
            return {
              ...adapter.descriptor,
              ...(await adapter.check(AbortSignal.timeout(3000))),
            };
          } catch {
            return {
              ...adapter.descriptor,
              available: false,
              reason: "Runner check failed.",
            };
          }
        },
      ),
    );
    this.options = checked;
    if (!this.adapters.has(OPENCODE_HARNESS.id))
      this.options.push({
        ...OPENCODE_HARNESS,
        available: false,
        reason: "The isolated OpenCode runner is not configured.",
      });
    return this.options;
  }

  connections() {
    return this.options;
  }
}

export function configuredHarnesses(sql: Sql) {
  const model = process.env.MOMENTUM_OPENCODE_MODEL?.trim();
  const adapters: HarnessAdapter[] = [new MockAdapter()];
  if (
    model &&
    (model === OPENCODE_GO_MODEL ||
      /^momentum\/[A-Za-z0-9_.-]{1,80}$/.test(model))
  )
    adapters.push(new OpenCodeAdapter(model));
  const runner = process.env.MOMENTUM_WORKSTATION_RUNNER_ID?.trim();
  if (isRunnerId(runner)) {
    for (const [descriptor, pinnedModel, configuredVersion] of [
      [
        CODEX_HARNESS,
        CODEX_WORKSTATION_MODEL,
        process.env.MOMENTUM_CODEX_CLI_VERSION,
      ],
      [
        CURSOR_HARNESS,
        CURSOR_WORKSTATION_MODEL,
        process.env.MOMENTUM_CURSOR_CLI_VERSION,
      ],
    ] as const) {
      const version = configuredVersion?.trim();
      if (version && /^[0-9A-Za-z._-]{1,100}$/.test(version))
        adapters.push(
          new WorkstationAdapter(descriptor, sql, runner, pinnedModel, version),
        );
    }
  }
  return new HarnessRegistry(adapters);
}
