import { build } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Bundles the real extraction module (src/content/extraction/*) into a single
// IIFE script, in memory, so real-browser e2e tests can inject the actual
// production logic into fixture pages instead of driving the full built
// extension. This is what closes the jsdom coverage gap: jsdom never fetches
// external stylesheets so it can't see inherited `cursor: pointer`, etc.
// Real Chromium (via Playwright) does.
export async function buildExtractionBundle(): Promise<string> {
  const result = await build({
    configFile: false,
    root: __dirname,
    logLevel: 'warn',
    build: {
      write: false,
      lib: {
        entry: path.resolve(__dirname, 'entry.ts'),
        name: 'ExtractionAudit',
        formats: ['iife'],
        fileName: () => 'bundle.js',
      },
      minify: false,
    },
  });

  const output = Array.isArray(result) ? result[0] : result;
  const chunk = (output as { output: { code?: string }[] }).output.find(o => 'code' in o);
  if (!chunk?.code) throw new Error('extraction bundle build produced no code');
  return chunk.code;
}
