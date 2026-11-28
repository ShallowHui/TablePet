import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreRoot = path.resolve(__dirname, '../../packages/core');
const coreAssetsDir = path.resolve(coreRoot, 'assets');
const coreDistDir = path.resolve(coreRoot, 'dist');
const coreWidgetBundle = path.resolve(coreDistDir, 'tablepet.iife.js');
const coreBuildScript = path.resolve(coreRoot, 'scripts/build.mjs');

const MIME_MAP: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

function ensureCoreWidgetBundle(): void {
  if (!existsSync(coreWidgetBundle)) {
    execFileSync(process.execPath, [coreBuildScript], {
      cwd: coreRoot,
      stdio: 'inherit',
    });
  }
}

function serveStaticFile(filePath: string, res: import('node:http').ServerResponse): boolean {
  if (!existsSync(filePath)) return false;
  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_MAP[ext] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(readFileSync(filePath));
  return true;
}

function tablepetAssetsAndWidgetPlugin(): Plugin {
  return {
    name: 'tablepet-web-assets-and-widget',
    buildStart() {
      ensureCoreWidgetBundle();
    },
    configureServer(server) {
      ensureCoreWidgetBundle();
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url ?? '/').split('?')[0] ?? '/';
        if (rawUrl === '/widget/tablepet.iife.js') {
          if (serveStaticFile(coreWidgetBundle, res)) return;
        }
        if (rawUrl.startsWith('/widget/assets/')) {
          const rel = path.basename(rawUrl);
          if (serveStaticFile(path.join(coreAssetsDir, rel), res)) return;
        }
        if (rawUrl.startsWith('/assets/')) {
          const rel = path.basename(rawUrl);
          if (serveStaticFile(path.join(coreAssetsDir, rel), res)) return;
        }
        next();
      });
    },
    closeBundle() {
      ensureCoreWidgetBundle();
      const outDir = path.resolve(__dirname, 'dist');
      const outAssets = path.join(outDir, 'assets');
      const outWidget = path.join(outDir, 'widget');
      const outWidgetAssets = path.join(outWidget, 'assets');

      mkdirSync(outAssets, { recursive: true });
      mkdirSync(outWidgetAssets, { recursive: true });

      cpSync(coreAssetsDir, outAssets, { recursive: true });
      cpSync(coreWidgetBundle, path.join(outWidget, 'tablepet.iife.js'));
      cpSync(coreAssetsDir, outWidgetAssets, { recursive: true });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: process.env.VITEST ? [] : [tablepetAssetsAndWidgetPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        embedDemo: path.resolve(__dirname, 'embed-demo.html'),
      },
    },
  },
});
