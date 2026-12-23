// Measures the points from the 23 December review, against the running demo (start it first with ./start.sh).
//   node scripts/quality-check.mjs [you,searchapi,serpapi] [us,uk,in,…]
// Products: colour filter accuracy, brand's own-shop share, sale items in each feed.
// Photos: portrait share (sizes read from the files) and the chosen gender in feeds.
// Repeat runs use saved results; a fresh run costs a few searches per country on SearchApi and SerpApi.
import { photoSize } from '../lib/image-size.mjs';
import { isColour } from '../lib/filters.mjs';
import { brandSites } from '../lib/youcom.mjs';

const BASE = process.env.DEMO_URL || 'http://localhost:4600';
const providers = (process.argv[2] || 'you,searchapi,serpapi').split(',');
const countries = (process.argv[3] || 'us,uk,in').split(',');
const get = async (path) => {
  const r = await fetch(BASE + path, { signal: AbortSignal.timeout(150_000) });
  return r.json();
};
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-');
const isSale = (p) => p.oldPrice > p.price;
const WOMEN = /\b(women|woman|womens|female|actress|girl|lady|ladies|she|her|gown|dress|dresses|skirt|bride|bridal|saree|lehenga)\b/i;
const MEN = /\b(men|man|mens|male|actor|boy|guy|gentleman|he|his|tuxedo|beard|groom|sherwani)\b/i;

for (const provider of providers) {
  console.log(`\n=== ${provider}`);
  for (const loc of countries) {
    const q = (more) => `provider=${provider}&location=${loc}&${more}`;
    // Sale items: On sale should lead with them, New arrivals and Trending should keep them last.
    const feeds = {};
    for (const f of ['trending', 'new-arrivals', 'on-sale']) feeds[f] = (await get(`/api/products/feed/${f}?${q('sex=female')}`)).products || [];
    const firstSale = (l) => l.findIndex(isSale);
    const sale = `on sale: ${feeds['on-sale'].filter(isSale).length}/${feeds['on-sale'].length} discounted | `
      + ['new-arrivals', 'trending'].map((f) => `${f}: ${feeds[f].filter(isSale).length} sale items, first at #${firstSale(feeds[f]) + 1 || '-'}`).join(' | ');
    // Colour: share of results that name the chosen colour (Google's often show it only in the photo).
    const red = (await get(`/api/products/feed/new-arrivals?${q('sex=female&color=red')}`)).products || [];
    const colour = `red filter: ${pct(red.filter((p) => isColour(p, 'red')).length, red.length)} of ${red.length} name red`;
    // Own shop: products from the brand's own site on page 1 of a brand search.
    const own = [];
    for (const [brand, item, sex] of [['Zara', 'dress', 'female'], ['Gucci', 'shirt', 'male'], ['Mango', 'dress', 'female']]) {
      const list = (await get(`/api/products/search?${q(`sex=${sex}&query=${encodeURIComponent(`${brand} ${item}`)}`)}`)).products || [];
      const sites = brandSites(brand.toLowerCase());
      // Google's links all point to google.com, so there the seller's name tells whether it's the brand's own shop.
      const squash = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const isOwn = (p) => sites.some((d) => new URL(p.productLink).hostname.endsWith(d)) || squash(p.source) === squash(brand);
      own.push(`${brand} ${list.filter(isOwn).length}/${list.length}`);
    }
    // Photos: portrait share of a sample, and wrong-gender titles in the men's feeds.
    const photos = (await get(`/api/celebrity/local-influencers/feed?${q('sex=female')}`)).images || [];
    const sizes = await Promise.all(photos.slice(0, 12).map((p) => photoSize(p.originalUrl, 10_000)));
    const ok = sizes.filter(Boolean);
    let wrong = 0, total = 0;
    for (const route of ['feeds', 'local-events', 'fashion-week-feed', 'local-influencers/feed']) {
      const list = (await get(`/api/celebrity/${route}?${q('sex=male')}`)).images || [];
      total += list.length;
      wrong += list.filter((p) => WOMEN.test(p.title || '') && !MEN.test(p.title || '')).length;
    }
    console.log(`${loc} | ${sale}\n   | ${colour} | own shop: ${own.join(', ')}\n   | photos: ${pct(ok.filter(([w, h]) => h > w).length, ok.length)} portrait (${ok.length}/${sizes.length} loaded) | men's feeds: ${wrong} of ${total} photos titled as women`);
  }
}
