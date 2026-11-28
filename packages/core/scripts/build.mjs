import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const configFile = path.resolve(pkgRoot, 'vite.config.ts');

async function runBuild() {
  // 1. Build ESM library entry (dist/tablepet.es.js)
  process.env.TABLEPET_BUILD_TARGET = 'esm';
  await build({ root: pkgRoot, configFile });

  // 2. Build IIFE widget entry (dist/tablepet.iife.js) + copy dist/assets/
  process.env.TABLEPET_BUILD_TARGET = 'widget';
  await build({ root: pkgRoot, configFile });

  // Report bundle sizes (target: JS gzip < 40KB)
  for (const file of ['tablepet.es.js', 'tablepet.iife.js']) {
    const abs = path.resolve(pkgRoot, 'dist', file);
    const buf = readFileSync(abs);
    const gz = gzipSync(buf);
    const kb = (buf.byteLength / 1024).toFixed(2);
    const gzKb = (gz.byteLength / 1024).toFixed(2);
    console.log(`[core build] ${file}: ${kb} KB (gzip: ${gzKb} KB)`);
  }
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
