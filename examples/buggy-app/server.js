import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const todos = [{ id: 1, title: 'Write docs' }];
const PORT = process.env.PORT || 4321;
createServer(async (req, res) => {
  const json = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  if (req.url === '/' ) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(readFileSync(new URL('./public/index.html', import.meta.url))); }
  if (req.url === '/app.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(readFileSync(new URL('./public/app.js', import.meta.url))); }
  if (req.url === '/api/signup' && req.method === 'POST') {
    let body = ''; for await (const c of req) body += c;
    const { email } = JSON.parse(body || '{}');
    return email ? json(201, { ok: true, email }) : json(400, { error: 'email required' });
  }
  if (req.url === '/api/todos' && req.method === 'GET') {
    // BUG: typo, crashes on every request
    return json(500, { error: String(new TypeError("Cannot read properties of undefined (reading 'map')")) });
  }
  if (req.url === '/api/todos' && req.method === 'POST') { todos.push({ id: Date.now(), title: 'x' }); return json(201, todos); }
  res.writeHead(404); res.end('Not found');
}).listen(PORT, () => console.log(`buggy-app ready on http://localhost:${PORT}`));
