// Servidor local solo para probar la app en este computador.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../mi-ia');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
http.createServer(async (req, res) => {
  const name = path.basename(new URL(req.url, 'http://x').pathname) || 'index.html';
  try {
    const file = await readFile(path.join(root, name));
    res.writeHead(200, { 'Content-Type': mime[path.extname(name)] ?? 'text/plain', 'Cache-Control': 'no-store' }).end(file);
  } catch { res.writeHead(404).end(); }
}).listen(4173, '127.0.0.1');
