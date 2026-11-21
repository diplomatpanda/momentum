import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const compose = await readFile("ops/workstation/compose.native.yaml", "utf8");
const squid = await readFile("ops/workstation/squid.conf", "utf8");
const relayDockerfile = await readFile("ops/workstation/Dockerfile", "utf8");
const nativeDockerfile = await readFile(
  "ops/workstation/native.Dockerfile",
  "utf8",
);

test("workstation compose keeps relay and providers separated", () => {
  assert.match(compose, /MOMENTUM_RUNNER_TOKEN_FILE/);
  assert.match(
    compose,
    /target: \/run\/secrets\/momentum-runner-token[\s\S]*read_only: true/,
  );
  assert.match(compose, /provider-egress:\s*\n\s*internal: true/);
  assert.match(compose, /proxy-uplink:/);
  assert.equal(
    (
      compose.match(
        /MOMENTUM_NATIVE_EXECUTION: \$\{MOMENTUM_NATIVE_EXECUTION:-disabled\}/g,
      ) ?? []
    ).length,
    3,
  );
  assert.match(
    compose,
    /MOMENTUM_CODEX_SOCKET: \/run\/momentum-codex\/codex\.sock/,
  );
  assert.match(
    compose,
    /MOMENTUM_CURSOR_SOCKET: \/run\/momentum-cursor\/cursor\.sock/,
  );
  assert.match(compose, /MOMENTUM_RUNNER_CA_FILE/);
  assert.match(compose, /gateway_mode_ipv4: isolated/);
  assert.match(
    compose,
    /MOMENTUM_CODEX_CLI_VERSION: \$\{MOMENTUM_CODEX_CLI_VERSION:-\}/,
  );
  assert.match(
    compose,
    /MOMENTUM_CURSOR_CLI_VERSION: \$\{MOMENTUM_CURSOR_CLI_VERSION:-\}/,
  );
  assert.match(
    compose,
    /MOMENTUM_NATIVE_ALLOWANCE_GATE: \$\{MOMENTUM_CODEX_ALLOWANCE_VERIFIED:-0\}/,
  );
  assert.match(
    compose,
    /MOMENTUM_NATIVE_ALLOWANCE_GATE: \$\{MOMENTUM_CURSOR_ALLOWANCE_VERIFIED:-0\}/,
  );
  assert.ok((compose.match(/cap_drop: \[ALL\]/g) ?? []).length >= 3);
  assert.ok(
    (compose.match(/security_opt: \[no-new-privileges:true\]/g) ?? []).length >=
      3,
  );
  assert.equal((compose.match(/profiles: \[native\]/g) ?? []).length, 3);
  assert.match(
    compose,
    /  cursor-executor:\r?\n[\s\S]*?    tmpfs:\r?\n      - \/tmp:[^\r\n]+\r?\n      - \/profiles\/cursor\/\.cursor\/projects:size=64m,noexec,nosuid,nodev,uid=1000,gid=1000,mode=0700/,
  );
});

test("provider proxy denies unlisted network destinations", () => {
  assert.match(
    squid,
    /acl momentum_vendor dstdomain chatgpt\.com auth\.openai\.com api\.openai\.com api2\.cursor\.sh api5\.cursor\.sh cursor\.com cursor\.sh cursorapi\.com/,
  );
  assert.match(squid, /acl private_networks dst/);
  assert.match(squid, /http_access deny private_networks/);
  assert.match(squid, /http_access allow CONNECT momentum_vendor/);
  assert.match(squid, /http_access deny all/);
  assert.doesNotMatch(squid, /http_access allow all/);
});

test("Cursor agent API is explicitly allowlisted for CONNECT", () => {
  const vendorLine = squid
    .split("\n")
    .find((line) => line.startsWith("acl momentum_vendor dstdomain"));
  assert.ok(vendorLine);
  assert.ok(vendorLine.split(/\s+/).includes("api5.cursor.sh"));
  assert.doesNotMatch(vendorLine, /\*/);
});

test("images run as non-root and require provider script", () => {
  assert.match(relayDockerfile, /USER node/);
  assert.match(nativeDockerfile, /ARG BASE_IMAGE/);
  assert.match(
    nativeDockerfile,
    /COPY --chown=node:node scripts\/workstation-executor\.mjs/,
  );
  assert.match(nativeDockerfile, /native-versions\.json/);
  assert.match(nativeDockerfile, /native-codex-config\.toml/);
  assert.match(nativeDockerfile, /native-cursor-config\.json/);
  assert.match(nativeDockerfile, /USER node/);
});
