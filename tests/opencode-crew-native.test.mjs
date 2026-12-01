import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFile,
  mkdtemp,
  mkdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createGoGateway } from "../ops/opencode/go-gateway.mjs";
import { OpenCodeAdapter } from "../worker-dist/worker/adapters/opencode.js";

const runtime = process.env.MOMENTUM_TEST_OPENCODE_DIR;
const key = "search_selected_library";
const source = {
  id: "fixture",
  version: 1,
  title: "Notes",
  body: "The trial used a blue test cartridge.",
};

function inference(model, requests) {
  return async (body) => {
    requests.push(body);
    const result = body.messages.find(({ role }) => role === "tool");
    const calls = result
      ? undefined
      : [
          {
            index: 0,
            id: "call_fixture",
            type: "function",
            function: { name: key, arguments: '{"query":"cartridge"}' },
          },
        ];
    const event = (delta, finish_reason = null) =>
      `data: ${JSON.stringify({
        id: "fixture",
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
    return (
      event({
        role: "assistant",
        ...(calls
          ? { tool_calls: calls }
          : { content: "The trial used a blue cartridge [source 1]." }),
      }) +
      event({}, calls ? "tool_calls" : "stop") +
      "data: [DONE]\n\n"
    );
  };
}

async function address(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

for (const hosted of [false, true]) {
  test(
    `pinned OpenCode completes a scoped search and draft via ${hosted ? "Go gateway" : "local inference"}`,
    { skip: !runtime, timeout: 50_000, concurrency: false },
    async () => {
      const requests = [];
      const root = await mkdtemp(join(tmpdir(), "momentum-native-crew-"));
      const provider = hosted ? "opencode-go" : "momentum";
      const model = hosted ? "deepseek-v4.1-flash" : "draft";
      const stream = inference(model, requests);
      const listener = hosted
        ? createGoGateway(
            "oc_sk_native_fixture_only",
            async (_, { body }) =>
              new Response(await stream(JSON.parse(body)), {
                headers: { "content-type": "text/event-stream" },
              }),
            { enableTools: true },
          )
        : createServer(async (request, response) => {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.end(await stream(JSON.parse(Buffer.concat(chunks))));
          });
      let child;
      let log = "";
      const gatewayRequests = [];
      if (hosted) {
        listener.on("request", (request, response) => {
          if (request.url !== "/v1/chat/completions") return;
          const chunks = [];
          request.on("data", (chunk) => chunks.push(chunk));
          response.on("finish", () => {
            if (response.statusCode >= 400) {
              const body = JSON.parse(Buffer.concat(chunks));
              gatewayRequests.push(
                JSON.stringify({
                  status: response.statusCode,
                  session: request.headers["x-opencode-session"],
                  tools: body.tools,
                  roles: body.messages.map(
                    ({ role, tool_calls, tool_call_id }) => ({
                      role,
                      tool_calls,
                      tool_call_id,
                    }),
                  ),
                }),
              );
            }
          });
        });
      }
      const priorFlag = process.env.MOMENTUM_ENABLE_OPENCODE_GO_TOOLS;
      try {
        process.env.MOMENTUM_ENABLE_OPENCODE_GO_TOOLS = "1";
        const base = await address(listener);
        const tempListener = createServer();
        const runner = await address(tempListener);
        await new Promise((resolve) => tempListener.close(resolve));
        const port = new URL(runner).port;
        const sandbox = join(root, "sandbox");
        await mkdir(sandbox);
        const globalConfig = join(root, "config", "opencode");
        await mkdir(globalConfig, { recursive: true });
        await symlink(
          join(runtime, "node_modules"),
          join(globalConfig, "node_modules"),
          "junction",
        );
        await writeFile(
          join(globalConfig, "package.json"),
          JSON.stringify({
            dependencies: { "@opencode-ai/plugin": "1.19.3" },
          }),
        );
        await copyFile(
          join(runtime, "package-lock.json"),
          join(globalConfig, "package-lock.json"),
        );
        for (const file of ["crew-search-plugin.mjs", "crew-search.mjs"])
          await copyFile(
            new URL(`../ops/opencode/${file}`, import.meta.url),
            join(root, file),
          );
        await symlink(
          join(runtime, "node_modules"),
          join(root, "node_modules"),
          "junction",
        );
        const config = join(root, "opencode.json");
        await writeFile(
          config,
          JSON.stringify({
            enabled_providers: [provider],
            plugin: [pathToFileURL(join(root, "crew-search-plugin.mjs")).href],
            default_agent: "momentum",
            model: `${provider}/${model}`,
            small_model: `${provider}/${model}`,
            autoupdate: false,
            share: "disabled",
            snapshot: false,
            formatter: false,
            lsp: false,
            compaction: { auto: false },
            permission: { "*": "deny" },
            agent: {
              momentum: {
                mode: "primary",
                steps: 3,
                permission: { "*": "deny" },
              },
            },
            provider: {
              [provider]: {
                npm: "@ai-sdk/openai-compatible",
                name: "Fixture",
                options: { baseURL: base + "/v1", apiKey: "fixture-only" },
                models: {
                  [model]: {
                    name: "Fixture",
                    tool_call: true,
                    limit: { context: 8192, output: 1024 },
                  },
                },
              },
            },
          }),
        );
        const exe = join(
          runtime,
          "node_modules",
          "opencode-ai",
          "bin",
          process.platform === "win32" ? "opencode.exe" : "opencode",
        );
        child = spawn(
          exe,
          [
            "serve",
            "--print-logs",
            "--log-level",
            "DEBUG",
            "--hostname",
            "127.0.0.1",
            "--port",
            port,
          ],
          {
            cwd: sandbox,
            windowsHide: true,
            env: {
              PATH: process.env.PATH,
              SystemRoot: process.env.SystemRoot,
              TEMP: root,
              TMP: root,
              HOME: root,
              USERPROFILE: root,
              XDG_CONFIG_HOME: join(root, "config"),
              XDG_DATA_HOME: join(root, "data"),
              XDG_CACHE_HOME: join(root, "cache"),
              XDG_STATE_HOME: join(root, "state"),
              OPENCODE_CONFIG: config,
              OPENCODE_DISABLE_MODELS_FETCH: "true",
              OPENCODE_DISABLE_PROJECT_CONFIG: "true",
              OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
            },
          },
        );
        child.stdout.on("data", (buffer) => {
          log = (log + buffer).slice(-5000);
        });
        child.stderr.on("data", (buffer) => {
          log = (log + buffer).slice(-5000);
        });
        child.on("error", (error) => {
          log += error.message;
        });
        const signal = AbortSignal.timeout(35_000);
        let ids;
        while (!ids && !signal.aborted && child.exitCode === null) {
          ids = await fetch(runner + "/experimental/tool/ids", { signal })
            .then((response) => response.json())
            .catch(() => undefined);
          if (!ids) await delay(200);
        }
        assert.ok(Array.isArray(ids) && ids.includes(key), log);
        const adapter = new OpenCodeAdapter(
          `${provider}/${model}`,
          runner,
          (url, options) =>
            fetch(
              String(url).replace("http://momentum-go:8080", base),
              options,
            ),
        );
        const companion = {
          name: "Fixture",
          role: "Research",
          instructions: "Use the approved source.",
          specialties: [],
        };
        const input = {
          runId: "fixture",
          companion,
          scope: {
            kind: "quest",
            goal: "Report the test cartridge color",
            questTitle: "Trial",
            questNotes: null,
            items: [source],
            capabilityIds: ["read_library", "write_draft"],
            crewAssets: [
              {
                id: "tool",
                version: 1,
                name: "Search selected Library sources",
                kind: "tool",
                runtimeKey: key,
              },
            ],
          },
        };
        const session = await adapter.start(input, signal);
        const result = await adapter
          .execute(session, input, {
            signal,
            authorize: async () => {},
            emit: async () => {},
          })
          .catch((failure) => {
            if (!gatewayRequests.length) throw failure;
            throw new Error(
              `Fixture gateway rejected: ${gatewayRequests.join("\n")}`,
              { cause: failure },
            );
          });
        assert.match(result.body, /blue cartridge \[source 1\]/);
        assert.equal(requests.length, 2);
        assert.deepEqual(
          requests[0].tools.map(({ function: fn }) => fn.name),
          [key],
        );
        assert.ok(!JSON.stringify(requests[0]).includes(source.body));
        assert.match(
          requests[1].messages.find(({ role }) => role === "tool").content,
          /blue test cartridge/,
        );
      } finally {
        if (priorFlag === undefined)
          delete process.env.MOMENTUM_ENABLE_OPENCODE_GO_TOOLS;
        else process.env.MOMENTUM_ENABLE_OPENCODE_GO_TOOLS = priorFlag;
        if (child && child.exitCode === null) {
          const closed = once(child, "close").catch(() => undefined);
          child.kill();
          await closed;
        }
        listener.closeAllConnections();
        await new Promise((resolve) => listener.close(resolve));
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}
