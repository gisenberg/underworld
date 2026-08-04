import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { spawnSync } from "node:child_process";

const isoName = "Origin-Ultima-Underworld-I-II.iso";
const sourceUrl = `https://archive.org/download/origin-ultima-underworld-i-ii/${isoName}`;
const expectedSha1 = "ff9951d82857f8897071f8f3311403e04c11fb6c";
const downloadAttempts = 6;

// DOS installer files the engine never reads; excluding them keeps the
// published site free of executables it does not use.
const unusedFiles = [
  "INSTALL.DAT",
  "INSTALL.OLB",
  "LHA.DOC",
  "LHA.EXE",
  "UINSTALL.EXE",
  "UWSOUND.EXE",
];

async function sha1(path) {
  const hash = createHash("sha1");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function download() {
  for (let attempt = 1; attempt <= downloadAttempts; attempt += 1) {
    try {
      const response = await fetch(sourceUrl);
      if (!response.ok || !response.body) {
        throw new Error(`Asset download failed with HTTP ${response.status}`);
      }
      await pipeline(Readable.fromWeb(response.body), createWriteStream(isoName));
      return;
    } catch (error) {
      rmSync(isoName, { force: true });
      if (attempt === downloadAttempts) {
        throw error;
      }
      const waitSeconds = Math.min(60, 5 * 2 ** (attempt - 1));
      process.stdout.write(`Attempt ${attempt} failed (${error.message}); retrying in ${waitSeconds}s\n`);
      await delay(waitSeconds * 1000);
    }
  }
}

if (!existsSync(isoName)) {
  process.stdout.write(`Downloading ${sourceUrl}\n`);
  await download();
}

if (statSync(isoName).size !== 23_937_024) {
  throw new Error(`${isoName} has an unexpected byte length`);
}

const actualSha1 = await sha1(isoName);
if (actualSha1 !== expectedSha1) {
  throw new Error(`${isoName} failed SHA-1 verification: ${actualSha1}`);
}

if (!existsSync("original/UW/DATA/LEV.ARK")) {
  mkdirSync("original", { recursive: true });
  const exclusions = unusedFiles.map((name) => `-x!UW/${name}`);
  const extraction = spawnSync("7z", ["x", "-ooriginal", isoName, "UW/*", ...exclusions], {
    stdio: "inherit",
  });
  if (extraction.error) {
    throw extraction.error;
  }
  if (extraction.status !== 0) {
    throw new Error(`7z extraction failed with exit code ${extraction.status}`);
  }
}

process.stdout.write("Original Ultima Underworld I assets are verified and ready.\n");

