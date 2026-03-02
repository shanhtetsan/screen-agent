import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import { resolve } from 'path';

function copyStaticPlugin() {
  return {
    name: 'copy-static',
    writeBundle() {
      fs.mkdirSync('dist/icons', { recursive: true });
      fs.readdirSync('icons').forEach(f =>
        fs.copyFileSync(`icons/${f}`, `dist/icons/${f}`)
      );

      // Copy manifest, fix paths
      const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf-8'));
      fs.writeFileSync('dist/manifest.json', JSON.stringify(manifest, null, 2));
    },
  };
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    copyStaticPlugin(),
  ],
  root: '.',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'esnext',
    minify: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        popup:      resolve(__dirname, 'popup.html'),
        background: resolve(__dirname, 'src/background.js'),
        content:    resolve(__dirname, 'src/content.js'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
});