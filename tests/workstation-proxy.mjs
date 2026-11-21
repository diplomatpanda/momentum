import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";

const exec = promisify(execFile);
const proxyImage = process.env.MOMENTUM_PROXY_IMAGE?.trim();
const curlImage =
  process.env.MOMENTUM_CURL_IMAGE?.trim() || "curlimages/curl:8.10.1";
const available = Boolean(proxyImage);

async function run(args, options = {}) {
  return exec("docker", args, { windowsHide: true, ...options });
}

test(
  "Squid starts with the native boundary and blocks direct or private egress",
  {
    skip:
      !available && "Set MOMENTUM_PROXY_IMAGE to run the Docker smoke test.",
  },
  async () => {
    const suffix = randomBytes(4).toString("hex");
    const internal = `momentum-boundary-${suffix}`;
    const uplink = `momentum-uplink-${suffix}`;
    const squid = `momentum-squid-${suffix}`;
    const config = resolve("ops/workstation/squid.conf");
    try {
      await run([
        "network",
        "create",
        "--internal",
        "--opt",
        "com.docker.network.bridge.gateway_mode_ipv4=isolated",
        "--label",
        "momentum.m6.boundary=true",
        internal,
      ]);
      await run([
        "network",
        "create",
        "--label",
        "momentum.m6.boundary=true",
        uplink,
      ]);
      await run([
        "run",
        "-d",
        "--name",
        squid,
        "--network",
        internal,
        "--read-only",
        "--user",
        "13:13",
        "--tmpfs",
        "/var/cache/squid:size=64m,uid=13,gid=13,mode=0700",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "--mount",
        `type=bind,src=${config},dst=/etc/squid/squid.conf,readonly`,
        "--entrypoint",
        "/usr/sbin/squid",
        proxyImage,
        "-N",
        "-f",
        "/etc/squid/squid.conf",
      ]);
      await run(["network", "connect", uplink, squid]);
      for (let attempt = 0; attempt < 15; attempt += 1) {
        const state = (
          await run(["inspect", "-f", "{{.State.Running}}", squid])
        ).stdout.trim();
        if (state === "true") break;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
      }
      assert.equal(
        (
          await run(["inspect", "-f", "{{.State.Running}}", squid])
        ).stdout.trim(),
        "true",
      );
      await run([
        "exec",
        squid,
        "squid",
        "-k",
        "parse",
        "-f",
        "/etc/squid/squid.conf",
      ]);

      const deniedProxy = async (target) =>
        run([
          "run",
          "--rm",
          "--network",
          internal,
          curlImage,
          "--max-time",
          "4",
          "--proxy",
          `http://${squid}:3128`,
          target,
        ]);
      await assert.rejects(() => deniedProxy("https://example.com"));
      await assert.rejects(() => deniedProxy("https://10.0.0.1"));
      await assert.rejects(() =>
        run([
          "run",
          "--rm",
          "--network",
          internal,
          curlImage,
          "--max-time",
          "4",
          "https://example.com",
        ]),
      );
    } finally {
      await run(["rm", "-f", squid]).catch(() => undefined);
      await run(["network", "rm", internal]).catch(() => undefined);
      await run(["network", "rm", uplink]).catch(() => undefined);
    }
  },
);
