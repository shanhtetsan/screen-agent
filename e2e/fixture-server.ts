import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ROUTES: Record<string, string> = {
  '/usird-dashboard':  'usird-dashboard.html',
  '/github-home':      'github-home.html',
  '/brightspace-home': 'brightspace-home.html',
  '/bmcc-home':       'bmcc-home.html',
};

export function startFixtureServer(port = 4000): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const file = ROUTES[req.url ?? ''];
      if (!file) { res.writeHead(404); res.end('Not found'); return; }
      const filePath = path.join(__dirname, 'fixtures', 'pages', file);
      try {
        const html = fs.readFileSync(filePath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      } catch { res.writeHead(500); res.end('Read error'); }
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}
