// Checks photo quality for every photo feed in every country, on one provider.
//   node --env-file=.env scripts/image-check.mjs [you|searchapi|serpapi] [photos to sample, default 12]
// For each feed it counts the photos that came back, then downloads the first few full-size photos and
// reports how many load, how many are portrait and how many are at least 1000 pixels tall.
// On SearchApi and SerpApi every feed and country is one paid search (48 in all); You.com image search is free for now.
import { COUNTRIES, findRoute } from '../lib/routes.mjs';
import { photoSize } from '../lib/image-size.mjs';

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

const measure = (url) => photoSize(url, 10_000);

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
