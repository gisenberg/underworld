// Watchable lit motion capture.
//
// The frame oracle records raw index and ownership buffers, which catch
// discontinuities but cannot show what a player sees. This script screenshots
// the raw 172x112 viewport at the brightest light profile for a set of poses
// and motion sequences, upscales every still with a point filter, and
// assembles each sequence into an animated GIF for direct viewing.
//
// Usage:
//   npm run build
//   node scripts/capture-motion.mjs [--out DIR] [--port PORT]

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const outputDirectory = option("out", "motion-capture");
const port = Number(option("port", 5191));
const origin = `http://127.0.0.1:${port}`;

const poses = [
  { name: "corridor", worldX: 32, mapY: 2, yaw: 0, pitch: -0.25 },
  { name: "wall-head-on", worldX: 32, mapY: 2, yaw: 0, pitch: 0 },
  { name: "diagonal", worldX: 32, mapY: 1.5, yaw: Math.PI / 4, pitch: -0.2 },
  { name: "slope", worldX: 31.5, mapY: 2.5, yaw: Math.PI / 2, pitch: -0.25 },
  { name: "doorway", worldX: 46.5, mapY: 7.5, yaw: Math.PI / 2, pitch: -0.35 },
  { name: "long-run", worldX: 6.5, mapY: 3.5, yaw: Math.PI / 2, pitch: -0.1 },
];

const sequences = [
  {
    name: "walk-forward",
    steps: Array.from({ length: 33 }, (_, step) => ({
      worldX: 32, mapY: 2 + step * 0.02, yaw: Math.PI / 2, pitch: -0.15,
    })),
  },
  {
    name: "rotate",
    steps: Array.from({ length: 33 }, (_, step) => ({
      worldX: 32, mapY: 2, yaw: step * (Math.PI / 32), pitch: -0.1,
    })),
  },
  {
    name: "strafe",
    steps: Array.from({ length: 33 }, (_, step) => ({
      worldX: 31.6 + step * 0.025, mapY: 2, yaw: Math.PI / 2, pitch: -0.15,
    })),
  },
];

async function waitForServer() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(origin);
      if (response.ok) return;
    } catch {
      // The server is still binding.
    }
    await delay(500);
  }
  throw new Error(`The preview server never answered on ${origin}`);
}

async function pose(page, step, label) {
  const failed = await page.evaluate(([worldX, mapY, yaw, pitch]) => {
    try {
      window.uwSourceFrameCapture.setPose(worldX, mapY, yaw, pitch);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, [step.worldX, step.mapY, step.yaw, step.pitch]);
  if (failed) throw new Error(`${label}: ${failed}`);
  // Two animation frames: one applies the pose, the next draws it.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no animation frame within 15 seconds")), 15000);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    }));
  }));
}

async function main() {
  rmSync(outputDirectory, { recursive: true, force: true });
  mkdirSync(outputDirectory, { recursive: true });
  const server = spawn(
    "npx",
    ["vite", "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
    { stdio: "ignore" },
  );
  const browser = await chromium.launch({
    args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    await waitForServer();
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    await page.goto(`${origin}/?capture=1&level=0&pose=32,2,0,-0.25`, { waitUntil: "load" });
    await page.waitForFunction(() => window.uwSourceFrameCapture !== undefined, { timeout: 180000 });
    await page.evaluate(() => window.uwSourceFrameCapture.setLightProfile(7));
    const canvas = page.locator("#view canvas").first();

    for (const still of poses) {
      await pose(page, still, still.name);
      const raw = `${outputDirectory}/${still.name}.raw.png`;
      await canvas.screenshot({ path: raw });
      execFileSync("convert", [
        raw, "-filter", "point", "-resize", "400%", `${outputDirectory}/${still.name}.png`,
      ]);
    }

    for (const sequence of sequences) {
      const directory = `${outputDirectory}/${sequence.name}`;
      mkdirSync(directory, { recursive: true });
      for (const [index, step] of sequence.steps.entries()) {
        await pose(page, step, `${sequence.name} step ${index}`);
        await canvas.screenshot({ path: `${directory}/${String(index).padStart(3, "0")}.png` });
      }
      execFileSync("ffmpeg", [
        "-y", "-framerate", "8", "-i", `${directory}/%03d.png`,
        "-vf", "scale=688:448:flags=neighbor",
        `${outputDirectory}/${sequence.name}.gif`,
      ], { stdio: "ignore" });
    }
    console.log(`Captured ${poses.length} stills and ${sequences.length} sequences into ${outputDirectory}`);
  } finally {
    await browser.close();
    server.kill("SIGTERM");
  }
}

await main();
