import { createConnection } from "node:net";

const MAX_FRAME_BYTES = 262_144;
const decoder = new TextDecoder("utf-8", { fatal: true });

export const workstationProtocolVersion = "2";

export const workstationProviders = {
  codex: { model: "gpt-6-luna", envPrefix: "MOMENTUM_CODEX" },
  cursor: { model: "grok-4.7", envPrefix: "MOMENTUM_CURSOR" },
};

export function isRequestId(value) {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      value,
    )
  );
}

export async function* readMessages(stream) {
  let pending = Buffer.alloc(0);
  for await (const chunk of stream) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(offset, end);
      if (pending.length + part.length > MAX_FRAME_BYTES)
        throw new Error("The workstation message exceeded its size limit.");
      pending = Buffer.concat([pending, part]);
      offset = end + 1;
      if (newline !== -1) {
        const message = JSON.parse(decoder.decode(pending));
        if (!message || typeof message !== "object" || Array.isArray(message))
          throw new Error("Invalid workstation message.");
        pending = Buffer.alloc(0);
        yield message;
      }
    }
  }
  if (pending.length) throw new Error("Incomplete workstation message.");
}

export function writeMessage(socket, message) {
  const line = JSON.stringify(message) + "\n";
  if (Buffer.byteLength(line) > MAX_FRAME_BYTES)
    return Promise.reject(new Error("The workstation message is too large."));
  return new Promise((resolve, reject) => {
    socket.write(line, (error) => (error ? reject(error) : resolve()));
  });
}

export function openExecutor(path, signal) {
  const socket = createConnection({ path });
  const abort = () => socket.destroy();
  socket.once("close", () => signal?.removeEventListener("abort", abort));
  socket.on("error", () => {});
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  return socket;
}

export async function executorStatus(path, action, signal) {
  const socket = openExecutor(path, signal);
  try {
    await writeMessage(socket, { action });
    for await (const message of readMessages(socket)) return message;
    throw new Error("The workstation executor did not answer.");
  } finally {
    socket.destroy();
  }
}
