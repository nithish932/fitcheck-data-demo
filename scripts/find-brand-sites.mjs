// Finds each brand's own website for lib/brands.json, and saves the confirmed ones to lib/brand-sites-found.json.
//   node scripts/find-brand-sites.mjs
// For each brand it tries brandname.com (and brand-name.com for names of several words), and keeps a site only if
// it opens, isn't a parked "domain for sale" page, names the brand, and looks like a clothing shop. Once 90% of brands
// are checked the list counts as complete: a FitCheck brand not in it gets no own-site search instead of a guess. It reads at most
// the first 150 KB of each home page. Progress is saved as it goes, so a stopped run carries on where it left off.
import dns from 'node:dns/promises';
import fs from 'node:fs';

const OUT = new URL('../lib/brand-sites-found.json', import.meta.url);
const PROGRESS = new URL('../.cache/brand-site-check.json', import.meta.url);
const { brands, words } = JSON.parse(fs.readFileSync(new URL('../lib/brands.json', import.meta.url), 'utf8'));
// Brands named like ordinary words ("White", "Jacket") match unrelated sites, so they're skipped.
const WORDS = new Set(words);
const AT_ONCE = 48;
// Public DNS, at most 40 lookups at a time: thousands at once overwhelm a home router, and its failures
// would look like "no such site".
const resolver = new dns.Resolver({ timeout: 4000, tries: 2 });
resolver.setServers(['1.1.1.1', '8.8.8.8']);
let lookups = 0;
const waiting = [];
async function lookup(domain) {
  while (lookups >= 40) await new Promise((r) => waiting.push(r));
  lookups++;
  try {
    await resolver.resolve4(domain);
    return true;
  } catch (e) {
    // Only "no such name" means the site doesn't exist; anything else is unknown, and is tried again next run.
    if (['ENOTFOUND', 'ENODATA', 'ENONAME'].includes(e.code)) return false;
    return 'error';
  } finally {
    lookups--;
    waiting.shift()?.();
  }
}
const MAX_BYTES = 150_000;

const squash = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const hyphen = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const PARKED = /domain (is|may be) for sale|buy this domain|this domain (name )?(is|has)|hugedomains|sedo\.com|dan\.com|afternic|parkingcrew|bodis\.com|domain parking|godaddy\.com\/domainsearch|is available for purchase|coming soon|under construction/i;
const SHOP = /add to (bag|cart|basket)|shopping (bag|cart)|\bbasket\b|\bcart\b|new arrivals|new in\b|ready[- ]to[- ]wear|clothing|dresses|\bshop (now|women|men|all)|collections?\b|lookbook|womenswear|menswear/gi;

/** Reads the start of a page: enough for its title, site name and menu. */
async function start(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(7_000), headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36', 'accept-language': 'en' } });
  if (!res.ok || !/html/.test(res.headers.get('content-type') || '')) { res.body?.cancel().catch(() => {}); return null; }
  const reader = res.body.getReader();
  let html = '';
  const dec = new TextDecoder();
  while (html.length < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    html += dec.decode(value, { stream: true });
  }
  reader.cancel().catch(() => {});
  return { html, finalUrl: res.url };
}

async function check(brand) {
  if (WORDS.has(brand)) return null;
  const k = squash(brand);
  // brandname.com first, then brand-name.com, then the endings of the countries the demo covers.
  const stems = [...new Set([k, hyphen(brand)])];
  const candidates = [...new Set(['com', 'in', 'co.uk', 'fr', 'de', 'it', 'com.au', 'ca'].flatMap((end) => stems.map((s) => `${s}.${end}`)))];
  // Look up every guess at once (fast), then open only the ones that exist, in order.
  const exists = await Promise.all(candidates.map(async (d) => {
    const bare = await lookup(d);
    return bare === true ? true : (await lookup(`www.${d}`)) === true ? true : bare === 'error' ? 'error' : false;
  }));
  for (const domain of candidates.filter((_, i) => exists[i] === true).slice(0, 4)) {
    try {
      const page = await start(`https://${domain}/`).catch(() => start(`https://www.${domain}/`));
      if (!page) continue;
      const head = page.html.slice(0, MAX_BYTES);
      const title = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '') + ' ' + (head.match(/og:site_name["'][^>]*content=["']([^"']+)/i)?.[1] || '');
      if (PARKED.test(head.slice(0, 40_000))) continue;
      // The brand's name must be in the title or site name (short names must open the title), and the page must look like a clothing shop.
      const named = k.length >= 5 ? squash(title).includes(k) : squash(title).startsWith(k);
      const shopWords = new Set((head.match(SHOP) || []).map((w) => w.toLowerCase())).size;
      if (named && shopWords >= 2) return new URL(page.finalUrl).hostname.replace(/^www\./, '');
    } catch {
      // No such site, or it didn't answer: try the next guess.
    }
  }
  // A lookup failed, so "no site" isn't certain: leave it for the next run.
  return exists.includes('error') ? undefined : null;
}

// Try a few names without saving: node scripts/find-brand-sites.mjs "Gucci,Biba,Sezane"
if (process.argv[2]) {
  for (const b of process.argv[2].split(',')) console.log(b.padEnd(24), (await check(b.trim())) || '-');
  process.exit(0);
}
const progress = fs.existsSync(PROGRESS) ? JSON.parse(fs.readFileSync(PROGRESS, 'utf8')) : {};
const todo = brands.filter((b) => !(b in progress));
console.log(`${brands.length} brands, ${brands.length - todo.length} already checked, ${todo.length} to go`);
let done = 0;
const save = () => {
  fs.mkdirSync(new URL('../.cache/', import.meta.url), { recursive: true });
  fs.writeFileSync(PROGRESS, JSON.stringify(progress));
  const sites = Object.fromEntries(Object.entries(progress).filter(([, d]) => d).map(([b, d]) => [b.toLowerCase(), [d]]).sort());
  const checked = Object.keys(progress).length;
  fs.writeFileSync(OUT, `${JSON.stringify({ note: 'Brands whose own website was found and checked by scripts/find-brand-sites.mjs.', checkedAt: new Date().toISOString().slice(0, 10), checked, unchecked: brands.length - checked, complete: checked >= brands.length * 0.9, sites }, null, 0)}\n`);
};
const queue = [...todo];
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let b; (b = queue.shift()) !== undefined;) {
    const found = await check(b);
    if (found !== undefined) progress[b] = found;
    if (++done % 100 === 0) {
      save();
      console.log(`${done}/${todo.length} checked, ${Object.values(progress).filter(Boolean).length} sites found so far`);
    }
  }
}));
save();
console.log(`Done: ${Object.values(progress).filter(Boolean).length} of ${brands.length} brands have a confirmed site.`);
