import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { createDisposableDatabase } from "./disposable-database.mjs";

const mib = 1024 * 1024;
const limit = 128 * mib;
const budget = 64 * mib;
const mp4 = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
const gif = Buffer.from("GIF89a");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);

async function checksumFile(filename) {
  const digest = createHash("sha256");
  for await (const bytes of createReadStream(filename)) digest.update(bytes);
  return digest.digest("hex");
}

async function seedGallery(sql, root) {
  const item = randomUUID();
  await sql`
    INSERT INTO content_items
      (id, request_id, kind, title, body, captured_at, created_at, updated_at)
    VALUES (${item}, ${randomUUID()}, 'Note', 'Synthetic media review', 'Synthetic gallery', now(), now(), now())
  `;
  const assets = [];
  for (const [position, { prefix, size, name, mediaType }] of [
    { prefix: mp4, size: limit, name: "sample.mp4", mediaType: "video/mp4" },
    {
      prefix: gif,
      size: limit,
      name: "sample.gif",
      mediaType: "application/octet-stream",
    },
    {
      prefix: png,
      size: png.length,
      name: "sample.png",
      mediaType: "image/png",
    },
  ].entries()) {
    const stage = join(root, "stage-" + position);
    const file = await open(stage, "wx", 0o600);
    try {
      await file.writeFile(prefix);
      await file.truncate(size);
    } finally {
      await file.close();
    }
    const checksum = await checksumFile(stage);
    await mkdir(join(root, checksum.slice(0, 2)), { recursive: true });
    const filename = join(root, checksum.slice(0, 2), checksum);
    await rename(stage, filename);
    await sql`
      INSERT INTO content_asset_blobs
        (owner_key, checksum_sha256, byte_size, state, published_at)
      VALUES ('local', ${checksum}, ${size}, 'published', now())
    `;
    const attachment = randomUUID();
    await sql`
      INSERT INTO content_item_attachments
        (id, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position)
      VALUES (${attachment}, ${item}, ${"fixture:" + position}, ${name},
        ${mediaType}, ${checksum}, ${size}, ${position})
    `;
    assets.push({
      item,
      route: "/api/library/" + item + "/attachments/" + attachment,
      filename,
      checksum,
      size,
      mediaType,
    });
  }
  return assets;
}

async function withServer(serverPath, root, databaseUrl, cap, check) {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  socket.close();
  await once(socket, "close");
  const web = spawn(process.execPath, [serverPath], {
    cwd: dirname(serverPath),
    env: {
      ...process.env,
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      DATABASE_URL: databaseUrl,
      MOMENTUM_ASSET_ROOT: root,
      MOMENTUM_ASSET_MAX_BYTES: String(cap),
      NODE_ENV: "production",
    },
    stdio: "ignore",
  });
  const closed = once(web, "close");
  const base = "http://127.0.0.1:" + port;
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      if ((await fetch(base + "/ready").catch(() => null))?.ok)
        return await check(base, web.pid);
      assert.equal(web.exitCode, null, "The rehearsal web process exited");
      await delay(250);
    }
    throw new Error("The rehearsal web process never became ready");
  } finally {
    if (web.exitCode === null) web.kill("SIGKILL");
    await closed;
  }
}

async function measuredDownload(base, asset, { slow = false } = {}) {
  const started = performance.now();
  const response = await fetch(base + asset.route, {
    headers: { "Accept-Encoding": "identity" },
    signal: AbortSignal.timeout(120_000),
  });
  assert.equal(response.status, 200);
  const contentLength = response.headers.get("content-length");
  if (contentLength === null)
    assert.equal(response.headers.get("transfer-encoding"), "chunked");
  else assert.equal(Number(contentLength), asset.size);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const inline = asset.mediaType === "image/png";
  assert.equal(
    response.headers.get("content-type"),
    inline ? "image/png" : "application/octet-stream",
  );
  assert.match(
    response.headers.get("content-disposition"),
    inline ? /^inline;/ : /^attachment;/,
  );
  let size = 0;
  let firstByteMs = null;
  const digest = createHash("sha256");
  for await (const bytes of response.body) {
    firstByteMs ??= performance.now() - started;
    size += bytes.length;
    digest.update(bytes);
    if (slow) await delay(1);
  }
  assert.equal(size, asset.size);
  assert.equal(digest.digest("hex"), asset.checksum);
  return {
    firstByteMs: Math.round(firstByteMs),
    totalMs: Math.round(performance.now() - started),
  };
}

async function processRss(pid) {
  const report = await readFile("/proc/" + pid + "/status", "utf8");
  const matched = /^VmRSS:\s+(\d+) kB/m.exec(report);
  assert.ok(matched, "Linux process RSS is unavailable");
  return Number(matched[1]) * 1024;
}

async function measureConcurrent(base, pid, [first, second, small]) {
  for (let attempt = 0; attempt < 5; attempt++)
    await measuredDownload(base, small);
  const baseline = await processRss(pid);
  let peak = baseline;
  let finished = false;
  let readyChecks = 0;
  const sampling = (async () => {
    while (!finished) {
      peak = Math.max(peak, await processRss(pid));
      await delay(10);
    }
    peak = Math.max(peak, await processRss(pid));
  })();
  const readiness = (async () => {
    while (!finished) {
      const response = await fetch(base + "/ready", {
        signal: AbortSignal.timeout(5_000),
      });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      readyChecks += 1;
      await delay(100);
    }
  })();
  try {
    const downloads = await Promise.all([
      measuredDownload(base, first, { slow: true }),
      measuredDownload(base, second, { slow: true }),
    ]);
    assert.ok(
      readyChecks > 1,
      "Expected readiness checks during concurrent downloads",
    );
    console.log(
      JSON.stringify({
        baseline,
        peak,
        rssGrowth: peak - baseline,
        readyChecks,
        downloads,
      }),
    );
    assert.ok(
      peak - baseline <= budget,
      "Concurrent downloads exceeded the 64 MiB RSS growth budget",
    );
  } finally {
    finished = true;
    await Promise.all([readiness, sampling]);
  }
}

async function checkBrowser(base, asset) {
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [
      [393, 844],
      [1440, 900],
    ]) {
      const context = await browser.newContext({ viewport: { width, height } });
      try {
        const page = await context.newPage();
        await page.goto(base + "/library/" + asset.item + "#media-gallery");
        const link = page.getByRole("link", { name: "Download MP4 video" });
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          link.click(),
        ]);
        assert.equal(await download.failure(), null);
        assert.equal(await checksumFile(await download.path()), asset.checksum);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      } finally {
        await context.close();
      }
    }
    console.log("Browser downloads passed at 393px and 1440px");
  } finally {
    await browser.close();
  }
}

assert.equal(
  process.platform,
  "linux",
  "Run on Linux for process RSS measurements",
);
const previous = process.env.M24_PREVIOUS_SERVER;
assert.ok(
  previous,
  "Provide the previous standalone web entrypoint for rollback rehearsal",
);
const assetsRoot = await mkdtemp(
  join(tmpdir(), "momentum-m24-large-download-"),
);
try {
  const database = await createDisposableDatabase("momentum_m20_m24_large");
  try {
    const assets = await seedGallery(database.sql, assetsRoot);
    await withServer(
      resolve(".next/standalone/server.js"),
      assetsRoot,
      database.url,
      limit,
      async (base, pid) => {
        await measureConcurrent(base, pid, assets);
        await checkBrowser(base, assets[0]);
      },
    );
    await withServer(
      resolve(previous),
      assetsRoot,
      database.url,
      50 * mib,
      async (base) => {
        await measuredDownload(base, assets[2]);
        const oversized = await fetch(base + assets[0].route);
        assert.ok([404, 503].includes(oversized.status));
        await oversized.body?.cancel();
        assert.equal(
          await checksumFile(assets[0].filename),
          assets[0].checksum,
        );
      },
    );
    console.log(
      "Previous image and 50 MiB cap passed the retained-asset rollback check",
    );
  } finally {
    await database.close();
  }
} finally {
  await rm(assetsRoot, { recursive: true, force: true });
}
