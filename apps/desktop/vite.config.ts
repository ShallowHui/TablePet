import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreAssetsDir = path.resolve(__dirname, '../../packages/core/assets');

const MIME_MAP: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function serveStaticFile(filePath: string, res: import('node:http').ServerResponse): boolean {
  if (!existsSync(filePath)) return false;
  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_MAP[ext] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(readFileSync(filePath));
  return true;
}

function tablepetAssetsPlugin(): Plugin {
  return {
    name: 'tablepet-desktop-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url ?? '/').split('?')[0] ?? '/';
        if (rawUrl.startsWith('/assets/')) {
          const rel = path.basename(rawUrl);
          if (serveStaticFile(path.join(coreAssetsDir, rel), res)) return;
        }
        next();
      });
    },
    closeBundle() {
      const outAssets = path.resolve(__dirname, 'dist/assets');
      mkdirSync(outAssets, { recursive: true });
      cpSync(coreAssetsDir, outAssets, { recursive: true });
    },
  };
}

export default defineConfig({
  base: './',
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  plugins: process.env.VITEST ? [] : [tablepetAssetsPlugin()],
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
});
