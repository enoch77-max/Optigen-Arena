/**
 * Restores the self-hosted font binaries that src/app/globals.css and src/app/layout.tsx reference:
 *   public/fonts/inter-latin.woff2, inter-latin-ext.woff2, roboto-mono-latin.woff2, roboto-mono-latin-ext.woff2
 *
 * Run: node scripts/fetch-fonts.mjs
 * Files that are already present and valid are left alone, so it is safe to run before every build.
 * Both families are SIL OFL 1.1 (see public/fonts/LICENSE.txt).
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "..", "public", "fonts");
const SOURCE = "https://cdn.jsdelivr.net/fontsource/fonts";
const FILES = {
  "inter-latin.woff2": "inter:vf@latest/latin-wght-normal.woff2",
  "inter-latin-ext.woff2": "inter:vf@latest/latin-ext-wght-normal.woff2",
  "roboto-mono-latin.woff2": "roboto-mono:vf@latest/latin-wght-normal.woff2",
  "roboto-mono-latin-ext.woff2": "roboto-mono:vf@latest/latin-ext-wght-normal.woff2",
};

const isWoff2 = (bytes) => bytes.length > 1000 && bytes.subarray(0, 4).toString("latin1") === "wOF2";

await mkdir(DIR, { recursive: true });
let failed = 0;
for (const [name, source] of Object.entries(FILES)) {
  const file = path.join(DIR, name);
  if (existsSync(file) && isWoff2(await readFile(file))) {
    console.log(`✓ ${name} (present)`);
    continue;
  }
  try {
    const response = await fetch(`${SOURCE}/${source}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!isWoff2(bytes)) throw new Error("not a WOFF2 file");
    await writeFile(file, bytes);
    console.log(`↓ ${name} (${bytes.length} bytes)`);
  } catch (error) {
    failed += 1;
    console.error(`✗ ${name}: ${error.message}`);
  }
}
if (failed) process.exitCode = 1;
