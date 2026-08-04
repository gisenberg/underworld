// Writes a DOS-format UW1 save for a chosen browser pose, so the same state
// can be loaded in the original executable for a native comparison.
//
// Usage:
//   node scripts/export-native-save.mjs --out DIR [--pose x,y,yaw,pitch]
//                                       [--level N] [--slot N] [--port PORT]

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync } from "fflate";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};

const outputDirectory = option("out", "frame-oracle/native-save");
const port = Number(option("port", 5182));
const slot = Number(option("slot", 1));
const level = Number(option("level", 0));
const pose = option("pose", "32,2,0,0").split(",").map(Number);
const origin = `http://127.0.0.1:${port}`;

async function waitForServer() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      if ((await fetch(origin)).ok) return;
    } catch {
      // Still binding.
    }
    await delay(500);
  }
  throw new Error(`The preview server never answered on ${origin}`);
}

const server = spawn(
  "npx",
  ["vite", "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
  { stdio: "inherit" },
);
const browser = await chromium.launch({
  args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});

try {
  await waitForServer();
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  page.on("pageerror", (error) => console.error("page error:", error.message));
  await page.goto(
    `${origin}/?capture=1&level=${level}&pose=${pose.join(",")}&slot=${slot}`,
    { waitUntil: "load" },
  );
  await page.waitForFunction(() => window.uwSourceFrameCapture !== undefined, { timeout: 180000 });
  await page.evaluate(
    ([p, s]) => {
      window.uwSourceFrameCapture.setPose(p[0], p[1], p[2], p[3]);
      window.uwSourceFrameCapture.saveNative(s);
    },
    [pose, slot],
  );
  // The DOS bundle is encoded asynchronously; the dataset flag marks it done.
  await page.waitForFunction(
    (s) => document.querySelector("#view")?.dataset.dosSaveExport === `SAVE${s}`,
    slot,
    { timeout: 120000 },
  );
  const base64 = await page.evaluate(
    (s) => localStorage.getItem(`ultima-underworld-native-save-${s}`),
    slot,
  );
  if (!base64) {
    const keys = await page.evaluate(() => Object.keys(localStorage));
    throw new Error(`No native save in local storage. Keys present: ${keys.join(", ")}`);
  }

  const zip = new Uint8Array(Buffer.from(base64, "base64"));
  const files = unzipSync(zip);
  mkdirSync(`${outputDirectory}/SAVE${slot}`, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith("/")) continue;
    const leaf = name.split("/").pop();
    writeFileSync(`${outputDirectory}/SAVE${slot}/${leaf}`, bytes);
    console.log(`${leaf} ${bytes.length} bytes`);
  }
  console.log(`Wrote SAVE${slot} for pose ${pose.join(",")} on level ${level + 1}`);
} finally {
  await browser.close();
  server.kill("SIGTERM");
}
