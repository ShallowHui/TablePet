import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isWidget = process.env.TABLEPET_BUILD_TARGET === 'widget';

function copyCharacterAssetsPlugin(): Plugin {
  return {
    name: 'copy-tablepet-assets',
    closeBundle() {
      const srcDir = path.resolve(__dirname, 'assets');
      const outDir = path.resolve(__dirname, 'dist/assets');
      if (!existsSync(srcDir)) return;
      mkdirSync(outDir, { recursive: true });
      cpSync(srcDir, outDir, { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: isWidget ? [copyCharacterAssetsPlugin()] : [],
  build: {
    outDir: 'dist',
    emptyOutDir: !isWidget,
    sourcemap: false,
    minify: 'esbuild',
    target: 'es2022',
    lib: isWidget
      ? {
          entry: path.resolve(__dirname, 'src/widget.ts'),
          name: 'TablePet',
          formats: ['iife'],
          fileName: () => 'tablepet.iife.js',
        }
      : {
          entry: path.resolve(__dirname, 'src/index.ts'),
          formats: ['es'],
          fileName: () => 'tablepet.es.js',
        },
  },
});
