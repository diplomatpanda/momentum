import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import ts from "typescript";
import { isLocalTestTarget } from "../local-test-target";

export type LibraryFixtureRequest = {
  method: string;
  body: string;
  json: unknown;
  url: string;
  headers: Headers;
};

export type LibraryFixtureResponse = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
};

export type LibraryFixtureHandler = (
  request: LibraryFixtureRequest,
) => LibraryFixtureResponse | Promise<LibraryFixtureResponse>;

const OUTBOX_DATABASE = "momentum-capture-outbox";
const browserModulePaths = {
  "/outbox-module.js": "lib/capture-outbox.ts",
  "/browser-request-id": "lib/browser-request-id.ts",
  "/capture-storage": "lib/capture-storage.ts",
  "/offline-restore-generation": "lib/offline-restore-generation.ts",
  "/task-outbox.js": "lib/task-outbox.ts",
} as const;

function readRequestBody(request: IncomingMessage) {
  return new Promise<string>((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) =>
      chunks.push(Buffer.from(chunk)),
    );
    request.on("end", () =>
      resolveBody(Buffer.concat(chunks).toString("utf8")),
    );
    request.on("error", reject);
  });
}

function writeResponse(
  response: ServerResponse,
  status: number,
  body: string | Buffer,
  headers: Record<string, string> = {},
) {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    ...headers,
    "content-length": Buffer.isBuffer(body)
      ? body.byteLength.toString()
      : Buffer.byteLength(body).toString(),
  });
  response.end(body);
}

export class M10LoopbackFixture {
  private readonly upstream: string;
  private readonly serviceWorkerSource: string;
  private readonly browserModules: ReadonlyMap<string, string>;
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });
  private port = 0;
  private serviceWorkerRevision = 2;
  private serviceWorkerPreparationFailure = false;
  private serviceWorkerPreparationPaths = new Set(["/share", "/offline"]);
  private serviceWorkerScriptSuffix = "";
  private hangingPaths = new Set<string>();
  private hangingResponses = new Set<ServerResponse>();
  private hangingRequestPaths: string[] = [];
  private restoreGeneration: string | null = null;
  private readonly defaultLibraryHandler: LibraryFixtureHandler = ({
    method,
    json,
  }) => {
    const requestId =
      typeof json === "object" && json && "requestId" in json
        ? String((json as { requestId?: unknown }).requestId ?? "fixture")
        : "fixture";
    if (method === "GET")
      return {
        status: 200,
        body: { items: [{ id: "private-fixture", body: "private fixture" }] },
      };
    return {
      status: 201,
      body: {
        item: {
          id: `fixture-${requestId}`,
          body: "fixture",
          userComment: null,
          title: "fixture",
          kind: "Note",
          version: 1,
        },
      },
    };
  };
  private libraryHandler: LibraryFixtureHandler = this.defaultLibraryHandler;
  private readonly requests: LibraryFixtureRequest[] = [];

  private constructor(
    upstream: string,
    serviceWorkerSource: string,
    browserModules: ReadonlyMap<string, string>,
  ) {
    this.upstream = upstream.replace(/\/$/, "");
    this.serviceWorkerSource = serviceWorkerSource;
    this.browserModules = browserModules;
  }

  static async create(
    upstream = process.env.BASE_URL ??
      `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? "3100"}`,
  ) {
    if (!isLocalTestTarget(upstream))
      throw new Error(
        "M10 loopback fixture requires a local Playwright target.",
      );
    const serviceWorkerSource = await readFile(
      resolve(process.cwd(), "public/service-worker.js"),
      "utf8",
    );
    // Serve the native import graph used by the browser's outbox fixture.
    const browserModules = await Promise.all(
      Object.entries(browserModulePaths).map(async ([route, file]) => {
        const source = await readFile(resolve(process.cwd(), file), "utf8");
        const compiledSource = ts.transpileModule(source, {
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
          },
        }).outputText;
        return [route, compiledSource] as const;
      }),
    );
    const fixture = new M10LoopbackFixture(
      upstream,
      serviceWorkerSource,
      new Map(browserModules),
    );
    await new Promise<void>((resolveListen, reject) => {
      fixture.server.once("error", reject);
      fixture.server.listen(0, "127.0.0.1", () => {
        const address = fixture.server.address();
        if (!address || typeof address === "string") {
          reject(new Error("Loopback fixture did not receive a TCP port."));
          return;
        }
        fixture.port = address.port;
        resolveListen();
      });
    });
    return fixture;
  }

  url(pathname = "/") {
    return `http://127.0.0.1:${this.port}${pathname}`;
  }

  close() {
    return new Promise<void>((resolveClose, reject) => {
      this.server.close((error) => (error ? reject(error) : resolveClose()));
    });
  }

  setLibraryHandler(handler: LibraryFixtureHandler) {
    this.libraryHandler = handler;
    this.requests.length = 0;
  }

  reset() {
    this.releaseHangingRequests();
    this.libraryHandler = this.defaultLibraryHandler;
    this.serviceWorkerRevision = 2;
    this.serviceWorkerPreparationFailure = false;
    this.serviceWorkerPreparationPaths = new Set(["/share", "/offline"]);
    this.serviceWorkerScriptSuffix = "";
    this.hangingPaths.clear();
    this.hangingRequestPaths = [];
    this.restoreGeneration = null;
    this.requests.length = 0;
  }

  setHangingPaths(paths: string[]) {
    this.hangingPaths = new Set(paths);
  }

  hangingRequests() {
    return [...this.hangingRequestPaths];
  }

  releaseHangingRequests() {
    for (const response of this.hangingResponses) {
      if (!response.destroyed && !response.writableEnded)
        writeResponse(response, 503, "fixture released hanging request");
    }
    this.hangingResponses.clear();
  }

  libraryRequests() {
    return [...this.requests];
  }

  setServiceWorkerRevision(revision: number) {
    this.serviceWorkerRevision = revision;
  }

  setServiceWorkerPreparationFailure(enabled: boolean, paths?: string[]) {
    this.serviceWorkerPreparationFailure = enabled;
    if (paths) this.serviceWorkerPreparationPaths = new Set(paths);
  }

  setServiceWorkerScriptSuffix(suffix: string) {
    this.serviceWorkerScriptSuffix = suffix;
  }

  setRestoreGeneration(generation: string | null) {
    this.restoreGeneration = generation;
  }

  private serviceWorker() {
    const source = this.serviceWorkerSource.replace(
      /const CACHE_NAME = `\$\{CACHE_PREFIX\}v\d+`;/,
      `const CACHE_NAME = \`\${CACHE_PREFIX}v${this.serviceWorkerRevision}\`;`,
    );
    return `${source}\n${this.serviceWorkerScriptSuffix}\n`;
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    try {
      const requestUrl = new URL(request.url ?? "/", this.url());
      if (requestUrl.pathname === "/service-worker.js") {
        writeResponse(response, 200, this.serviceWorker(), {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-store",
        });
        return;
      }
      const browserModule = this.browserModules.get(requestUrl.pathname);
      if (browserModule !== undefined) {
        writeResponse(response, 200, browserModule, {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-store",
        });
        return;
      }
      if (
        this.serviceWorkerPreparationFailure &&
        request.method === "GET" &&
        this.serviceWorkerPreparationPaths.has(requestUrl.pathname)
      ) {
        writeResponse(response, 503, "fixture preparation failure", {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        });
        return;
      }
      if (requestUrl.pathname === "/outbox") {
        writeResponse(
          response,
          200,
          `<!doctype html>
<html><head><meta charset="utf-8"><title>M10 outbox fixture</title></head>
<body><main><h1>M10 outbox fixture</h1><p id="fixture-ready">Loading…</p></main>
<script type="module">
  window.captureOutboxModuleReady = import("/outbox-module.js").then(async (module) => {
    window.captureOutbox = module;
    await navigator.serviceWorker.register("/service-worker.js", { scope: "/" });
    document.querySelector("#fixture-ready").textContent = "Ready";
  });
</script></body></html>`,
        );
        return;
      }
      if (requestUrl.pathname === "/api/library") {
        const body = await readRequestBody(request);
        let json: unknown = null;
        try {
          json = body ? JSON.parse(body) : null;
        } catch {
          json = null;
        }
        const headerEntries: [string, string][] = Object.entries(
          request.headers,
        ).flatMap(([name, value]) =>
          value === undefined
            ? []
            : [[name, Array.isArray(value) ? value.join(", ") : value]],
        );
        const fixtureRequest = {
          method: request.method ?? "GET",
          body,
          json,
          url: requestUrl.pathname + requestUrl.search,
          headers: new Headers(headerEntries),
        } satisfies LibraryFixtureRequest;
        this.requests.push(fixtureRequest);
        const result = await this.libraryHandler(fixtureRequest);
        writeResponse(
          response,
          result.status,
          result.body === undefined ? "" : JSON.stringify(result.body),
          {
            "content-type": "application/json; charset=utf-8",
            ...result.headers,
          },
        );
        return;
      }
      if (requestUrl.pathname === "/api/sync/generation") {
        writeResponse(
          response,
          200,
          JSON.stringify({ restoreGeneration: this.restoreGeneration }),
          {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        );
        return;
      }
      if (this.hangingPaths.has(requestUrl.pathname)) {
        this.hangingRequestPaths.push(requestUrl.pathname + requestUrl.search);
        this.hangingResponses.add(response);
        response.once("close", () => this.hangingResponses.delete(response));
        return;
      }
      await this.proxy(request, response, requestUrl);
    } catch (error) {
      writeResponse(response, 500, JSON.stringify({ error: String(error) }), {
        "content-type": "application/json; charset=utf-8",
      });
    }
  }

  private async proxy(
    request: IncomingMessage,
    response: ServerResponse,
    requestUrl: URL,
  ) {
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : await readRequestBody(request);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (name === "host" || name === "content-length" || name === "connection")
        continue;
      if (value !== undefined)
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const upstreamResponse = await fetch(
      `${this.upstream}${requestUrl.pathname}${requestUrl.search}`,
      {
        method: request.method,
        headers,
        body,
        redirect: "manual",
      },
    );
    const responseHeaders: Record<string, string> = {};
    upstreamResponse.headers.forEach((value, name) => {
      if (
        name !== "content-length" &&
        name !== "connection" &&
        name !== "content-encoding" &&
        name !== "transfer-encoding"
      )
        responseHeaders[name] = value;
    });
    writeResponse(
      response,
      upstreamResponse.status,
      Buffer.from(await upstreamResponse.arrayBuffer()),
      responseHeaders,
    );
  }
}

export { OUTBOX_DATABASE };
