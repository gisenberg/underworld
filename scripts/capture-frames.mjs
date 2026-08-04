// Repository-owned frame oracle.
//
// RENDERER.md previously depended on ad-hoc captures written to /tmp, which
// meant no result could be reproduced on another machine or compared against a
// later commit. This script drives the browser build through a fixed set of
// documented poses and motion sequences, records the raw renderer buffers
// rather than the composited view, and asserts the motion invariants that a
// texture-mapping regression violates.
//
// Usage:
//   node scripts/capture-frames.mjs [--out DIR] [--port PORT] [--keep-server]
//
// The buffers are:
//   indices  RGBA, red = source palette index, green = shade level,
//            blue = validity, alpha = flat-fill representative index.
//   tiles    RGBA, red/green = source tile coordinates scaled by 64,
//            blue = 193 + face + ceiling * 6, alpha = line-of-sight tile shade.
//
// Row zero is the bottom of the viewport in both buffers.

import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};

const outputDirectory = option("out", "frame-oracle");
const port = Number(option("port", 5174));
const keepServer = args.includes("--keep-server");
const origin = `http://127.0.0.1:${port}`;

// Every pose the renderer handoff calls out as a distinct failure mode. Each
// entry is a saved camera state: dungeon level, world X, map Y, yaw and pitch
// in radians. The level and coordinates are the browser build's own units.
//
// The coordinates are real open tiles on dungeon level 1, chosen from the
// parsed level data rather than guessed. The player cannot be placed in a
// closed tile, so an invented coordinate fails the run rather than degrading
// it quietly.
const poses = [
  { name: "starting-corridor", level: 0, worldX: 32, mapY: 2, yaw: 0, pitch: 0 },
  { name: "floor-dominated", level: 0, worldX: 32, mapY: 2, yaw: 0, pitch: -0.55 },
  // Tiles 31,1 and 33,2 are diagonals; standing between them puts a diagonal
  // and a square floor in the same view.
  { name: "diagonal-transition", level: 0, worldX: 32, mapY: 1.5, yaw: Math.PI / 4, pitch: -0.2 },
  // 31,2 and 32,2 neighbour sloped tiles.
  { name: "slope", level: 0, worldX: 31.5, mapY: 2.5, yaw: Math.PI / 2, pitch: -0.25 },
  { name: "cardinal-boundary-rising", level: 0, worldX: 32, mapY: 2, yaw: 0.7835, pitch: -0.2 },
  { name: "cardinal-boundary-falling", level: 0, worldX: 32, mapY: 2, yaw: 0.7875, pitch: -0.2 },
  // A door stands at 46,8; 46,7 is the open tile in front of it.
  { name: "doorway-floor", level: 0, worldX: 46.5, mapY: 7.5, yaw: Math.PI / 2, pitch: -0.35 },
  // A long open run, so distant tiles cross the reduced-texture cutoff.
  { name: "texture-cutoff", level: 0, worldX: 6.5, mapY: 3.5, yaw: Math.PI / 2, pitch: -0.1 },
];

// Motion sequences exist to catch defects a still frame cannot show. Each step
// is a pose, and the invariants below compare consecutive steps.
const sequences = [
  {
    name: "forward-translation",
    level: 0,
    steps: Array.from({ length: 9 }, (_, step) => ({
      worldX: 32,
      mapY: 2 + step * 0.0625,
      yaw: Math.PI / 2,
      pitch: -0.4,
    })),
  },
  {
    name: "cardinal-rotation",
    level: 0,
    steps: Array.from({ length: 17 }, (_, step) => ({
      worldX: 32,
      mapY: 2,
      yaw: 0.7 + step * 0.011,
      pitch: -0.3,
    })),
  },
  {
    name: "strafe-translation",
    level: 0,
    steps: Array.from({ length: 9 }, (_, step) => ({
      worldX: 31.75 + step * 0.0625,
      mapY: 2,
      yaw: Math.PI / 2,
      pitch: -0.4,
    })),
  },
];

function decode(base64) {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

/** Fraction of valid pixels whose source tile and face identifiers changed. */
function ownershipChurn(before, after) {
  let compared = 0;
  let changed = 0;
  for (let pixel = 0; pixel < before.length; pixel += 4) {
    const validBefore = before[pixel + 3] !== 0 || before[pixel + 2] !== 0;
    const validAfter = after[pixel + 3] !== 0 || after[pixel + 2] !== 0;
    if (!validBefore || !validAfter) continue;
    compared += 1;
    if (
      before[pixel] !== after[pixel] ||
      before[pixel + 1] !== after[pixel + 1] ||
      before[pixel + 2] !== after[pixel + 2]
    ) {
      changed += 1;
    }
  }
  return compared === 0 ? 0 : changed / compared;
}

/** Fraction of pixels that kept their tile and face but changed palette index. */
function stableOwnershipIndexChurn(tilesBefore, tilesAfter, indexBefore, indexAfter) {
  let compared = 0;
  let changed = 0;
  for (let pixel = 0; pixel < tilesBefore.length; pixel += 4) {
    if (indexBefore[pixel + 2] === 0 || indexAfter[pixel + 2] === 0) continue;
    if (
      tilesBefore[pixel] !== tilesAfter[pixel] ||
      tilesBefore[pixel + 1] !== tilesAfter[pixel + 1] ||
      tilesBefore[pixel + 2] !== tilesAfter[pixel + 2]
    ) {
      continue;
    }
    compared += 1;
    if (indexBefore[pixel] !== indexAfter[pixel]) changed += 1;
  }
  return compared === 0 ? 0 : changed / compared;
}

function median(values) {
  const sorted = [...values].sort((first, second) => first - second);
  const middle = sorted.length >> 1;
  return sorted.length === 0
    ? 0
    : sorted.length % 2 === 1
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
}

function medians(steps) {
  return {
    medianOwnershipChurn: median(steps.map((step) => step.ownershipChurn)),
    medianIndexChurn: median(steps.map((step) => step.indexChurn)),
  };
}

// Neither churn measure has a meaningful absolute target. Every step moves the
// camera, so the world point under a given screen pixel genuinely changes and
// some churn is correct. What is not correct is a discontinuity: a texture that
// flips at a cardinal boundary, or a visibility pop that swaps a large part of
// the viewport, both appear as a single step far above the sequence's own
// baseline while the pose steps stay uniform.
//
// The source does re-submit geometry when the view crosses a cardinal
// boundary, so the ownership test is deliberately loose enough to allow that
// while still catching a wholesale swap.
const OWNERSHIP_SPIKE_RATIO = 6;
const OWNERSHIP_SPIKE_FLOOR = 0.3;
const INDEX_SPIKE_RATIO = 1.5;
const INDEX_SPIKE_MARGIN = 0.12;

function spikes(name, steps) {
  const found = [];
  const { medianOwnershipChurn, medianIndexChurn } = medians(steps);
  for (const step of steps) {
    if (
      step.ownershipChurn > medianOwnershipChurn * OWNERSHIP_SPIKE_RATIO &&
      step.ownershipChurn > OWNERSHIP_SPIKE_FLOOR
    ) {
      found.push(
        `${name} step ${step.step}: tile and face ownership changed for ` +
        `${(step.ownershipChurn * 100).toFixed(1)}% of pixels against a ` +
        `${(medianOwnershipChurn * 100).toFixed(1)}% baseline, which is a visibility pop`,
      );
    }
    if (
      step.indexChurn > medianIndexChurn * INDEX_SPIKE_RATIO &&
      step.indexChurn > medianIndexChurn + INDEX_SPIKE_MARGIN
    ) {
      found.push(
        `${name} step ${step.step}: palette index changed for ` +
        `${(step.indexChurn * 100).toFixed(1)}% of pixels that kept their tile and ` +
        `face identity, against a ${(medianIndexChurn * 100).toFixed(1)}% baseline, ` +
        "which is a texture discontinuity rather than ordinary motion",
      );
    }
  }
  return found;
}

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

async function capture(page, level, pose, label) {
  const posed = await page.evaluate(
    ([worldX, mapY, yaw, pitch]) => {
      const capture = window.uwSourceFrameCapture;
      if (!capture) return "The capture hook is missing; load the page with ?capture=1";
      try {
        capture.setPose(worldX, mapY, yaw, pitch);
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    [pose.worldX, pose.mapY, pose.yaw, pose.pitch],
  );
  // The player cannot stand in a closed tile, so an unreachable pose is a
  // mistake in this file rather than a renderer defect. Say which one it is.
  if (posed) throw new Error(`${label}: ${posed}`);
  // Two animation frames: one applies the pose, the next draws and reads it.
  // The bound keeps a stalled render loop from hanging the whole run.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no animation frame within 15 seconds")), 15000);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    }));
  }));
  const frame = await page.evaluate(() => window.uwSourceFrameCapture.readFrame());
  return { level, ...frame, indices: decode(frame.indices), tiles: decode(frame.tiles) };
}

async function main() {
  rmSync(outputDirectory, { recursive: true, force: true });
  mkdirSync(outputDirectory, { recursive: true });

  const server = spawn(
    "npx",
    ["vite", "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
    { stdio: "inherit" },
  );
  const stopServer = () => {
    if (!keepServer) server.kill("SIGTERM");
  };

  const browser = await chromium.launch({
    args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const failures = [];
  const report = { poses: [], sequences: [] };

  try {
    await waitForServer();
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));

    // Loading a level costs far more than posing the camera within it, so the
    // page is only reloaded when the level actually changes.
    let loadedLevel;
    const load = async (level, pose) => {
      if (loadedLevel === level) return;
      const url = `${origin}/?capture=1&level=${level}` +
        `&pose=${pose.worldX},${pose.mapY},${pose.yaw},${pose.pitch}`;
      await page.goto(url, { waitUntil: "load" });
      await page.waitForFunction(() => window.uwSourceFrameCapture !== undefined, { timeout: 180000 });
      // The game starts unlit: profile 0 blacks out almost the whole viewport
      // beyond three tiles, which makes captured images unreadable and lets
      // flat fill replace most textured surfaces. Capturing at the brightest
      // profile keeps every buffer meaningful for texture diagnostics.
      await page.evaluate(() => window.uwSourceFrameCapture.setLightProfile(7));
      loadedLevel = level;
    };

    for (const pose of poses) {
      await load(pose.level, pose);
      const frame = await capture(page, pose.level, pose, pose.name);
      writeFileSync(`${outputDirectory}/${pose.name}.indices.raw`, frame.indices);
      writeFileSync(`${outputDirectory}/${pose.name}.tiles.raw`, frame.tiles);
      report.poses.push({
        name: pose.name,
        width: frame.width,
        height: frame.height,
        worldX: frame.worldX,
        mapY: frame.mapY,
        eyeHeight: frame.eyeHeight,
        yaw: frame.yaw,
        pitch: frame.pitch,
        lightProfile: frame.lightProfile,
      });
    }

    for (const sequence of sequences) {
      await load(sequence.level, sequence.steps[0]);

      let previous;
      const steps = [];
      for (const [index, pose] of sequence.steps.entries()) {
        const frame = await capture(page, sequence.level, pose, `${sequence.name} step ${index}`);
        if (previous) {
          const churn = ownershipChurn(previous.tiles, frame.tiles);
          const indexChurn = stableOwnershipIndexChurn(
            previous.tiles,
            frame.tiles,
            previous.indices,
            frame.indices,
          );
          steps.push({ step: index, ownershipChurn: churn, indexChurn });
        }
        previous = frame;
      }
      failures.push(...spikes(sequence.name, steps));
      report.sequences.push({ name: sequence.name, steps, ...medians(steps) });
    }

    writeFileSync(`${outputDirectory}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await browser.close();
    stopServer();
  }

  if (failures.length > 0) {
    console.error(failures.map((failure) => `FAIL ${failure}`).join("\n"));
    process.exitCode = 1;
    return;
  }
  console.log(`Captured ${poses.length} poses and ${sequences.length} sequences into ${outputDirectory}`);
}

await main();
