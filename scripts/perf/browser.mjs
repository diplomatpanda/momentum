import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { connect } from "node:tls";
import { chromium, devices } from "@playwright/test";
import { summarize } from "./benchmark.mjs";

const [address, revision, destination] = process.argv.slice(2);
const sampleCount = Number(process.env.MOMENTUM_BROWSER_SAMPLES ?? 30);
if (!Number.isInteger(sampleCount) || sampleCount < 2 || sampleCount > 100)
  throw new Error(
    "MOMENTUM_BROWSER_SAMPLES must be an integer from 2 through 100.",
  );
const base = new URL(address ?? "http://invalid");
if (
  process.env.MOMENTUM_BENCHMARK_REHEARSAL !== "1" ||
  !["127.0.0.1", "localhost"].includes(base.hostname) ||
  !/^[a-f0-9]{40}$/.test(revision ?? "") ||
  !destination
)
  throw new Error(
    "Point the browser benchmark at a loopback rehearsal and provide its exact commit and output file.",
  );

async function certificatePin() {
  if (base.protocol !== "https:") return [];
  if (!process.env.NODE_EXTRA_CA_CERTS)
    throw new Error("Provide the trusted rehearsal CA.");
  const pin = await new Promise((ok, fail) => {
    const socket = connect({
      host: base.hostname,
      port: Number(base.port || "443"),
      ca: readFileSync(process.env.NODE_EXTRA_CA_CERTS),
    });
    socket.setTimeout(3500, () =>
      socket.destroy(new Error("TLS check timed out.")),
    );
    socket.once("error", fail);
    socket.once("secureConnect", () => {
      const key = new X509Certificate(
        socket.getPeerCertificate().raw,
      ).publicKey.export({ type: "spki", format: "der" });
      ok(createHash("sha256").update(key).digest("base64"));
      socket.end();
    });
  });
  return ["--ignore-certificate-errors-spki-list=" + pin];
}

async function navigation(page, path) {
  const response = await page.goto(new URL(path, base).href, {
    waitUntil: "domcontentloaded",
    timeout: 12_000,
  });
  if (!response?.ok()) throw new Error("A rehearsal page was unavailable.");
  await page.locator("h1").first().waitFor({ state: "visible", timeout: 5000 });
  await page.waitForFunction(
    () => performance.getEntriesByName("first-contentful-paint").length > 0,
    undefined,
    { timeout: 5000 },
  );
  return page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0];
    return {
      timeToFirstByte: navigation.responseStart,
      firstContentfulPaint: performance.getEntriesByName(
        "first-contentful-paint",
      )[0].startTime,
    };
  });
}

const browser = await chromium.launch({ args: await certificatePin() });
const profiles = [
  ["desktop", { viewport: { width: 1440, height: 900 } }],
  [
    "mobile",
    {
      ...devices["Pixel 7"],
      viewport: { width: 393, height: 844 },
      deviceScaleFactor: 1,
    },
  ],
];
const measurements = [];
try {
  for (const [profile, contextOptions] of profiles) {
    for (const [surface, path] of [
      ["hideout", "/"],
      ["quests", "/quests"],
      ["library", "/library"],
    ]) {
      const samples = { cold: [], warm: [] };
      for (let i = 0; i < sampleCount; i++) {
        const context = await browser.newContext(contextOptions);
        try {
          const page = await context.newPage();
          samples.cold.push(await navigation(page, path));
          await page.goto("about:blank");
          samples.warm.push(await navigation(page, path));
        } finally {
          await context.close();
        }
      }
      for (const [cache, runs] of Object.entries(samples))
        measurements.push({
          profile,
          surface,
          cache,
          timeToFirstByte: summarize(runs.map((run) => run.timeToFirstByte)),
          firstContentfulPaint: summarize(
            runs.map((run) => run.firstContentfulPaint),
          ),
        });
    }
  }
  const path = resolve(destination);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify(
      {
        revision,
        chromium: browser.version(),
        sampleCount,
        measurements,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  await browser.close();
}
