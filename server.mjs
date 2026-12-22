// Local demo: FitCheck's product, celebrity and Lens routes running on SearchApi or You.com.
import fs from 'node:fs/promises';
import http from 'node:http';
import { findRoute } from './lib/routes.mjs';

const PORT = Number(process.env.PORT || 4600);
const PAGE = new URL('./public/index.html', import.meta.url);
const MAX_BODY = 10_000;

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw Object.assign(new Error('Request is too large.'), { status: 413 });
  }
  try {
    const body = JSON.parse(raw || '{}');
    if (body && typeof body === 'object') return body;
  } catch {
    // Reported below.
  }
  throw Object.assign(new Error('Body must be JSON.'), { status: 400 });
}

export const server = http.createServer(async (req, res) => {
  // Only pages opened from this machine may use the key (blocks DNS-rebinding and other sites).
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return json(res, 403, { message: 'Forbidden' });
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(await fs.readFile(PAGE));
  }
  const name = `${req.method} ${url.pathname}`;
  if (!findRoute(name, {})) return json(res, 404, { message: 'Not found' });
  if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return json(res, 403, { message: 'Forbidden' });
  try {
    const input = req.method === 'POST' ? await readJson(req) : Object.fromEntries(url.searchParams);
    const { body, meta } = await findRoute(name, input)(input);
    json(res, 200, body, { 'x-demo-meta': encodeURIComponent(JSON.stringify(meta)) });
  } catch (e) {
    if (!e.status) console.error(e);
    json(res, e.status || 500, { message: e.status ? e.message : 'Something went wrong in the demo server.' });
  }
});

if (import.meta.main ?? process.argv[1]?.endsWith('server.mjs')) {
  server.listen(PORT, '127.0.0.1', () => console.log(`FitCheck data demo: http://localhost:${PORT}`));
}
