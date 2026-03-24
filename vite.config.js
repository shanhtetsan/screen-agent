import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import { resolve } from 'path';

function copyStaticPlugin() {
  return {
    name: 'copy-static',
    writeBundle() {
      if (fs.existsSync('icons')) {
        fs.mkdirSync('dist/icons', { recursive: true });
        fs.readdirSync('icons').forEach(f =>
          fs.copyFileSync(`icons/${f}`, `dist/icons/${f}`)
        );
      }
    
    fs.writeFileSync("dist/manifest.json",JSON.stringify(
      JSON.parse(fs.readFileSync("manifest.json","utf-8")),null,2
    ));
  }
}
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
        popup:       resolve(__dirname, 'pages/popup.html'),
        sidepanel:   resolve(__dirname, 'pages/sidepanel.html'),
        'first-run': resolve(__dirname, 'pages/first-run.html'),
        background:  resolve(__dirname, 'src/background/background.js'),
        content:     resolve(__dirname, 'src/core/content.js'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
})