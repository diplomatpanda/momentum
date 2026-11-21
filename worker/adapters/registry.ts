import {
  OPENCODE_GO_MODEL,
  OPENCODE_HARNESS,
  isHarnessId,
  type HarnessOption,
} from "../../lib/harness";
import type { HarnessAdapter } from "./contract";
import { MockAdapter } from "./mock";
import { OpenCodeAdapter } from "./opencode";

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

export function configuredHarnesses() {
  const model = process.env.MOMENTUM_OPENCODE_MODEL?.trim();
  const adapters: HarnessAdapter[] = [new MockAdapter()];
  if (
    model &&
    (model === OPENCODE_GO_MODEL ||
      /^momentum\/[A-Za-z0-9_.-]{1,80}$/.test(model))
  )
    adapters.push(new OpenCodeAdapter(model));
  return new HarnessRegistry(adapters);
}
