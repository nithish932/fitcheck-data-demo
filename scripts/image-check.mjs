// Checks photo quality for every photo feed in every country, on one provider.
//   node --env-file=.env scripts/image-check.mjs [you|searchapi|serpapi] [photos to sample, default 12]
// For each feed it counts the photos that came back, then downloads the first few full-size photos and
// reports how many load, how many are portrait and how many are at least 1000 pixels tall.
// On SearchApi and SerpApi every feed and country is one paid search (48 in all); You.com image search is free for now.
import { COUNTRIES, findRoute } from '../lib/routes.mjs';

const provider = process.argv[2] || 'you';
const sample = Number(process.argv[3] || 12);
const FEEDS = {
  Celebrities: ['GET /api/celebrity/feeds', {}],
  'Fashion week': ['GET /api/celebrity/fashion-week-feed', {}],
  Events: ['GET /api/celebrity/local-events', {}],
  Influencers: ['GET /api/celebrity/local-influencers/feed', {}],
  'Fashion week search': ['GET /api/celebrity/fashion-week/search', { brand: 'Gucci', season: 'Spring', year: '2026', city: 'Milan' }],
  'Doppl (Zendaya)': ['GET /api/celebrity/images', { name: 'Zendaya' }],
};
// Name searches don't depend on the country, so they run once.
const ONCE = new Set(['Fashion week search', 'Doppl (Zendaya)']);

/** Width and height from the first bytes of a JPEG, PNG, GIF or WebP file. */
export function size(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] === 0x47 && b[1] === 0x49) return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === 'VP8L') { const n = b.readUInt32LE(21); return [1 + (n & 0x3fff), 1 + ((n >> 14) & 0x3fff)]; }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i < b.length - 9;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

async function measure(url) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36' }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok || !/image/.test(r.headers.get('content-type') || '')) return null;
    return size(Buffer.from(await r.arrayBuffer()));
  } catch {
    return null;
  }
}

const rows = [];
for (const [feed, [route, extra]] of Object.entries(FEEDS)) {
  for (const location of ONCE.has(feed) ? ['us'] : Object.keys(COUNTRIES)) {
    const q = { provider, sex: 'female', location, ...extra };
    let list = [];
    try {
      list = (await findRoute(route, q)(q)).body.images;
    } catch (e) {
      rows.push({ feed, location, error: e.message });
      continue;
    }
    const dims = await Promise.all(list.slice(0, sample).map((p) => measure(p.originalUrl)));
    const ok = dims.filter(Boolean);
    rows.push({ feed, location, photos: list.length, tried: dims.length, load: ok.length, portrait: ok.filter(([w, h]) => h > w).length, large: ok.filter(([, h]) => h >= 1000).length });
    const r = rows.at(-1);
    console.log(`${feed.padEnd(20)} ${location}  ${String(r.photos).padStart(2)} photos | of ${r.tried} checked: ${r.load} load, ${r.portrait} portrait, ${r.large} at least 1000px tall`);
  }
}
const sum = (k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
console.log(`\n${provider}: ${rows.filter((r) => r.photos).length} of ${rows.length} feeds returned photos.`
  + ` Of ${sum('tried')} photos checked: ${Math.round((100 * sum('load')) / sum('tried'))}% load,`
  + ` ${Math.round((100 * sum('portrait')) / sum('load'))}% of those portrait, ${Math.round((100 * sum('large')) / sum('load'))}% at least 1000px tall.`);
