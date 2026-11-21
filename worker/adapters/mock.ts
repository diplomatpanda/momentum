import { MOCK_HARNESS } from "../../lib/harness";
import { simulatedArtifact } from "../simulation";
import type {
  ExecutionControl,
  ExecutionInput,
  ExecutionSession,
  HarnessAdapter,
} from "./contract";

export class MockAdapter implements HarnessAdapter {
  readonly descriptor = MOCK_HARNESS;

  check() {
    return Promise.resolve({ available: true });
  }

  start() {
    return Promise.resolve({ nativeId: null });
  }

  async execute(
    _session: ExecutionSession,
    input: ExecutionInput,
    control: ExecutionControl,
  ) {
    control.signal.throwIfAborted();
    await control.authorize();
    return simulatedArtifact(input.scope);
  }

  cancel() {
    return Promise.resolve();
  }
}
