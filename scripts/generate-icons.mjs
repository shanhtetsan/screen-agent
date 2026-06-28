/**
 * Generates PNG icon files for the Chrome extension manifest from logo.svg.
 * Run: node scripts/generate-icons.mjs
 * Requires: sharp (already in devDependencies)
 */

import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const svgPath = path.join(root, 'src/assets/logo.svg');
const svgContent = fs.readFileSync(svgPath);

const sizes = [16, 32, 48, 128];

for (const size of sizes) {
  const outPath = path.join(root, `icons/icon${size}.png`);
  await sharp(svgContent)
    .resize(size, size)
    .png()
    .toFile(outPath);
  console.log(`Generated ${outPath} (${size}x${size})`);
}

console.log('Icon generation complete.');
