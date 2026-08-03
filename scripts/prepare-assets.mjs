import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { spawnSync } from "node:child_process";

const isoName = "Origin-Ultima-Underworld-I-II.iso";
const sourceUrl = `https://archive.org/download/origin-ultima-underworld-i-ii/${isoName}`;
const expectedSha1 = "ff9951d82857f8897071f8f3311403e04c11fb6c";

async function sha1(path) {
  const hash = createHash("sha1");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

if (!existsSync(isoName)) {
  process.stdout.write(`Downloading ${sourceUrl}\n`);
  const response = await fetch(sourceUrl);
  if (!response.ok || !response.body) {
    throw new Error(`Asset download failed with HTTP ${response.status}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(isoName));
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
  const extraction = spawnSync("7z", ["x", "-ooriginal", isoName, "UW/*"], {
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

