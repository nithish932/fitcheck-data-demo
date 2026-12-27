// The same routes FitCheck's product-service serves. `provider` picks who answers them:
// `searchapi` (default), `serpapi` (what FitCheck uses today) or `you`. All three get the
// same words, country, page and filters, so any difference in the results is the provider's own.
import fs from 'node:fs/promises';
import { UpstreamError } from './cache.mjs';
import { applyFilters, COLOURS, filterWords, isBrand, readFilters, STYLES, TYPES } from './filters.mjs';
import * as searchApi from './searchapi.mjs';
import * as serpApi from './serpapi.mjs';
import * as you from './youcom.mjs';
import { toProducts, toDetail, toStore, lensMatches, garmentFromTitles, toCelebrityImages, unpackToken, packToken } from './mappers.mjs';

export const COUNTRIES = {
  us: 'United States', uk: 'United Kingdom', ca: 'Canada', au: 'Australia', in: 'India', ae: 'United Arab Emirates', fr: 'France', de: 'Germany',
};
const LENS_QUERY = 'find the same product in this image available to buy on retail sites or as similar to this product as possible';
const MIN_PRICED_MATCHES = 4;
const scans = [];

const bad = (message) => new UpstreamError(message, 400);
const country = (q) => {
  const c = String(q.location || q.gl || 'us').toLowerCase();
  if (!COUNTRIES[c]) throw bad(`Unknown country "${c}".`);
  return c;
};
const pageOf = (q) => {
  const n = Number(q.page || 1);
  if (!Number.isInteger(n) || n < 1 || n > 20) throw bad('page must be between 1 and 20.');
  return n;
};
const onSerpApi = (q) => q.provider === 'serpapi';
const search = (q, params) => (onSerpApi(q) ? serpApi : searchApi).search(params);

const isSale = (p) => p.oldPrice > p.price;
/**
 * Sale items' place in a feed. Nothing is removed: On sale lists discounted items first; New arrivals and
 * Trending list them last, so those feeds lead with full-price items. Search and a chosen sort are left alone.
 */
const saleKey = (p, feedName) => (feedName === 'on-sale' ? (isSale(p) ? 0 : 1) : ['new-arrivals', 'trending'].includes(feedName) ? (isSale(p) ? 1 : 0) : 0);
export const saleOrder = (products, feedName) =>
  products.map((p, i) => [saleKey(p, feedName), i, p]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , p]) => p);

async function shopping(q, text, feedName) {
  const page = pageOf(q);
  const sale = feedName === 'on-sale';
  // Price and sorting are applied here, not by Google, because only one of the two can pass them on.
  // On sale also uses each source's own "on sale" switch: SerpApi's is strict, SearchApi's loose.
  const ask = (n) => search(q, {
    engine: 'google_shopping', q: text, gl: country(q), hl: 'en', location: COUNTRIES[country(q)], page: n > 1 ? n : undefined, on_sale: sale ? 'true' : undefined,
  });
  const { data, cached, ms } = await ask(page);
  let raw = data.shopping_results || [];
  const calls = [`Google Shopping · "${text}" · ${COUNTRIES[country(q)]}${sale ? ' · on sale only' : ''}`];
  // Under half the page discounted (SearchApi's loose switch): one more page, for more real sale items.
  if (sale && page === 1 && toProducts(raw).filter(isSale).length < 20) {
    const more = await ask(2).catch(() => null);
    const seen = new Set(raw.map((r) => r.product_id));
    raw = [...raw, ...(more?.data.shopping_results || []).filter((r) => !seen.has(r.product_id))];
    if (more) calls.push(`page 2, for more discounted items · ${toProducts(raw).filter(isSale).length} on sale`);
  }
  const f = readFilters(q);
  const filtered = applyFilters(toProducts(raw), f);
  const products = f.sort ? filtered : saleOrder(filtered, feedName);
  return {
    body: {
      products,
      pagination: { currentPage: page, totalResults: raw.length, filteredResults: products.length, hasNextPage: raw.length >= 20 },
    },
    meta: { calls, cached, ms },
  };
}

// FitCheck's own wording: "{brand} {colour} {type} {style} {query} clothing for {sex}", each word once.
export function wording(q, query) {
  // "for men" typed in the search beats the Women/Men setting, so the words never ask for both.
  const typed = /\b(women|womens|women's|ladies|female)\b/i.test(query) ? 'female' : /\b(men|mens|men's|male)\b/i.test(query) ? 'male' : null;
  const sex = typed || (q.sex === 'male' ? 'male' : 'female');
  const text = typed ? `${filterWords(readFilters(q))} ${query} clothing` : `${filterWords(readFilters(q))} ${query} clothing for ${sex}`;
  const seen = new Set();
  const key = (w) => w.toLowerCase().replace(/s$/, '');
  return text.split(/\s+/).filter((w) => w && !seen.has(key(w)) && seen.add(key(w))).join(' ');
}
// "On sale" is asked for in words only. Both Google providers also have a switch for it, but one is
// strict and the other barely does anything, so using them gave two unrelated lists.
const FEED_WORD = { trending: 'trending', 'new-arrivals': 'new', 'on-sale': 'on sale' };
const feed = (name) => (q) => shopping(q, wording(q, FEED_WORD[name]), name);

function searchText(q) {
  const text = String(q.query || '').trim();
  if (!text) throw bad('Type something to search for.');
  if (text.length > 150) throw bad('Search is too long.');
  return text;
}
const searchProducts = (q) => shopping(q, wording(q, searchText(q)));

async function immersiveDetail(q) {
  if (!q.pageToken) throw bad('pageToken is required.');
  const { data, cached, ms } = await search(q, { engine: 'google_product_page', product_token: q.pageToken });
  if (!data.product) throw new UpstreamError('No details found for this product.', 404);
  return { body: toDetail(data), meta: { calls: [onSerpApi(q) ? 'google_immersive_product' : 'google_product_page'], cached, ms } };
}

async function moreStores(q) {
  const token = unpackToken(q.nextPageToken);
  if (!token) throw bad('nextPageToken is not valid.');
  const { data, cached, ms } = await search(q, { engine: 'google_product_offers', product_token: token.t, page: token.page, gl: country(q) });
  const stores = (data.offers || []).map(toStore);
  return {
    body: { stores, totalStores: stores.length, storesNextPageToken: data.next_token ? packToken(data.next_token, 1) : data.pagination?.next ? packToken(token.t, token.page + 1) : null },
    meta: { calls: [onSerpApi(q) ? 'google_immersive_product' : `google_product_offers · page ${token.page}`], cached, ms },
  };
}

async function images(q, text, kind) {
  const { data, cached, ms } = await search(q, { engine: 'google_images', q: text, gl: country(q), hl: 'en', location: COUNTRIES[country(q)], size: 'large', aspect_ratio: 'tall' });
  const { list, other } = byGender(toCelebrityImages(data.images), q, kind);
  const calls = [`Google Images · "${text}" · ${COUNTRIES[country(q)]} · portrait only`, ...(other ? [`${other} of the other gender dropped`] : [])];
  return { body: { query: text, images: list, totalResults: list.length }, meta: { calls, cached, ms } };
}

// Words in a photo's title that say whose photo it is. "Suit" and "model" are left out: both are worn and done by everyone.
const WOMEN_WORDS = /\b(women|woman|womens|female|actress|actresses|girl|girls|lady|ladies|she|her|gown|dress|dresses|skirt|bride|bridal|saree|sari|lehenga|wife|mother|queen|princess|ballerina)\b/i;
const MEN_WORDS = /\b(men|man|mens|male|actor|actors|boy|boys|guy|guys|gentleman|gentlemen|he|his|tuxedo|beard|husband|father|groom|sherwani|king|prince)\b/i;
// Feeds are for the chosen gender; name searches (doppl, influencer by name) are about one person, so aren't filtered.
const GENDER_FEEDS = new Set(['celebrities', 'fashionWeekFeed', 'fashionWeekSearch', 'events', 'influencersFeed']);

/**
 * Photos for the chosen gender, by the words in their titles: a photo whose title clearly names the other gender
 * is dropped, ones that clearly match come first, and ones that say neither follow.
 */
export function byGender(photos, q, kind) {
  if (!GENDER_FEEDS.has(kind)) return { list: photos, other: 0 };
  const [mine, theirs] = q.sex === 'male' ? [MEN_WORDS, WOMEN_WORDS] : [WOMEN_WORDS, MEN_WORDS];
  const isMine = (p) => mine.test(p.title || '');
  const isTheirs = (p) => theirs.test(p.title || '') && !isMine(p);
  const kept = photos.filter((p) => !isTheirs(p));
  return { list: [...kept.filter(isMine), ...kept.filter((p) => !isMine(p))], other: photos.length - kept.length };
}
function celebrityName(q) {
  const name = String(q.name || '').trim();
  if (!name || name.length > 80) throw bad('Enter a name.');
  return name;
}
// A short free-text field: letters, numbers and a few signs, at most `max` characters.
const field = (v, label, max = 40) => {
  const t = String(v || '').replace(/[^\p{L}\p{N}&'. -]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > max) throw bad(`${label} is too long.`);
  return t;
};
const gender = (q) => (q.sex === 'male' ? 'men' : 'women');
const place = (q) => COUNTRIES[country(q)];
const join = (...parts) => parts.filter(Boolean).join(' ');

// FitCheck's image queries, word for word as its backend builds them. Empty filters are skipped.
export const IMAGE_QUERIES = {
  // FitCheck's celebrity wording has no gender and returns mostly women, so "male"/"female" leads it here.
  celebrities: (q) => `${q.sex === 'male' ? 'male' : 'female'} celebrity red carpet fashion ${place(q)} full body`,
  fashionWeekFeed: (q) => join(gender(q), place(q), 'fashion week runway show full body recent'),
  fashionWeekSearch: (q) => {
    const typed = field(q.q, 'Search', 80);
    if (typed) return join(typed, 'fashion week runway show full body');
    const year = String(q.year || '').trim();
    if (year && !/^(19|20)\d\d$/.test(year)) throw bad('Year must look like 2026.');
    return join(field(q.brand, 'Brand'), field(q.season, 'Season', 20), year, field(q.city, 'Location', 40), gender(q), 'fashion week runway show full body');
  },
  events: (q) => join(place(q), gender(q), 'celebrities red carpet event premiere award show full length look'),
  doppl: (q) => `${celebrityName(q)} red carpet full body image recent`,
  influencersFeed: (q) => join(gender(q), 'INFLUENCERS', place(q), 'solo fashion full body'),
  influencerSearch: (q) => join(celebrityName(q), 'Full body solo standing fashion style images recent'),
};
const IMAGE_ROUTES = {
  'GET /api/celebrity/feeds': 'celebrities',
  'GET /api/celebrity/fashion-week-feed': 'fashionWeekFeed',
  'GET /api/celebrity/fashion-week/search': 'fashionWeekSearch',
  'GET /api/celebrity/local-events': 'events',
  'GET /api/celebrity/images': 'doppl',
  'GET /api/celebrity/local-influencers/feed': 'influencersFeed',
  'GET /api/celebrity/influencers/search': 'influencerSearch',
};

function imageLink(body) {
  let url;
  try {
    url = new URL(String(body.imageUrl || ''));
  } catch {
    throw bad('Paste a full image link, starting with https://');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw bad('The image link must start with https://');
  return url.href;
}

const similarText = (garment, body) => `${garment} for ${body.sex === 'male' ? 'male' : 'female'}`;

// You.com can't look at photos, so SearchApi does its scans. SerpApi does its own, as in FitCheck today.
async function analyzeLens(body) {
  const onYouCom = body.provider === 'you';
  const scannedBy = onSerpApi(body) ? 'SerpApi' : 'SearchApi';
  const href = imageLink(body);
  const gl = country(body);
  const started = Date.now();
  const lens = await search(onYouCom ? { ...body, provider: 'searchapi' } : body, {
    engine: 'google_lens', search_type: 'all', url: href, q: LENS_QUERY, country: gl === 'uk' ? 'gb' : gl, hl: 'en',
  });
  const found = lens.data.visual_matches || [];
  const matches = lensMatches(found);
  const out = { imageUrl: href, matches, similar: [], similarQuery: null, totalFound: found.length, scannedBy, saved: true };
  const calls = [`Google Lens, through ${scannedBy}`];
  let cached = lens.cached;

  const garment = matches.length < MIN_PRICED_MATCHES ? garmentFromTitles(found) : null;
  if (garment) {
    out.similarQuery = garment;
    const text = similarText(garment, body);
    if (onYouCom) {
      const more = await youProducts(body, text);
      out.similar = more.body.products.slice(0, 12);
      calls.push(...more.meta.calls);
      cached = cached && more.meta.cached;
    } else {
      const more = await search(body, { engine: 'google_shopping', q: text, gl, hl: 'en', location: COUNTRIES[gl] });
      out.similar = toProducts(more.data.shopping_results).slice(0, 12);
      calls.push(`Google Shopping · "${text}"`);
      cached = cached && more.cached;
    }
  }
  const at = scans.findIndex((s) => s.imageUrl === out.imageUrl);
  if (at >= 0) scans.splice(at, 1);
  scans.unshift({ id: String(Date.now()), imageUrl: out.imageUrl, gl, matchCount: matches.length, createdAt: new Date().toISOString() });
  scans.length = Math.min(scans.length, 20);
  return { body: out, meta: { calls, cached, ms: Date.now() - started } };
}

// ---- You.com ----

const PER_PAGE = 60;

/**
 * The brand's own site is a priority, not a limit: up to half a page of its products go first,
 * then every other shop, then any more from the brand's site. Repeats are dropped.
 */
export function ownSitesFirst(own, others, perPage = PER_PAGE) {
  const head = own.slice(0, perPage / 2);
  const seen = new Set();
  return [...head, ...others, ...own.slice(perPage / 2)].filter((p) => !seen.has(p.id) && seen.add(p.id));
}

// "dresses" → "dress", "shirts" → "shirt", "dress" stays "dress".
const stem = (w) => w.toLowerCase().replace(/(ss|sh|ch|x)es$/, '$1').replace(/([^s])s$/, '$1');
export function byTypedWords(products, typed) {
  const words = [...new Set(String(typed || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])].map(stem);
  if (!words.length) return products;
  const score = (p) => {
    const have = new Set((`${p.title} ${p.brand || ''}`.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []).map(stem));
    return words.filter((w) => have.has(w)).length;
  };
  return products.map((p, i) => [score(p), i, p]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((r) => r[2]);
}

async function youProducts(q, text, feedName) {
  const page = pageOf(q);
  const f = readFilters(q);
  // Search shows what was typed, in You.com's order, with only the filters the user picked. The extras below
  // (brand's own site and country shops searched too, authenticity ranking, sale order) are for feeds only.
  const feed = !!feedName;
  // With a brand in the filter, a feed also searches the brand's own website. Those go first; other shops still show.
  const named = feed ? f.brand || null : null;
  const sites = named ? you.brandSites(named) : [];
  // With no brand, the country's main clothing shops are searched too, for more shops per page.
  const shopsHere = !feed || named ? [] : you.countryShops(country(q));
  const [all, own, local] = await Promise.all([
    you.shopSearch(text, country(q), page),
    sites.length ? you.shopSearch(text, country(q), page, sites).catch(() => null) : null,
    shopsHere.length ? you.shopSearch(text, country(q), page, shopsHere).catch(() => null) : null,
  ]);
  const ownList = own?.data.products || [];
  const merged = ownSitesFirst(ownList, local ? you.blend(all.data.products, local.data.products) : all.data.products);
  let filtered = applyFilters(merged, { ...f, strictColour: true });
  // Search: You.com returns whole shop pages, so products closest to the typed words come first (by how many of
  // them the name contains; "dresses" counts for "dress"). Nothing is removed. A chosen sort is left alone.
  if (!feed && !f.sort) filtered = byTypedWords(filtered, q.query);
  // Nothing is removed, only ordered. With a brand: its own site, then official retailers' items of that brand,
  // then other shops' items naming it (where copies turn up), second-hand and rental after them, then other
  // brands, and comparison sites last.
  // Without a brand, real shops come before comparison sites. Colour order stays within each group.
  // Second-hand and rental shops come after shops selling new items of the same kind.
  const rank = (p) => {
    if (!feed) return 0;
    if (you.isComparison(p.productLink)) return 6;
    const used = you.isSecondHand(p.productLink);
    if (!named) return used ? 1 : 0;
    if (you.isBrandSite(p.productLink, named)) return 0;
    if (!isBrand(p, named)) return used ? 5 : 4;
    if (you.isOfficialRetailer(p.productLink)) return 1;
    return used ? 3 : 2;
  };
  const found = merged;
  // Authenticity first, then sale items' place for this feed (see saleOrder). On sale pulls discounted items
  // forward before the page is cut; New arrivals and Trending cut the page first and then move its sale items
  // to the end, so they stay on the page instead of falling off it.
  const order = (list, bySale) => list.map((p, i) => [rank(p), bySale ? saleKey(p, feedName) : 0, i, p]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).map((r) => r[3]);
  const products = f.sort
    ? filtered.slice(0, PER_PAGE)
    : feedName === 'on-sale' ? order(filtered, true).slice(0, PER_PAGE) : order(order(filtered, false).slice(0, PER_PAGE), true);
  const shops = (r) => `${r.data.shops} ${r.data.shops === 1 ? 'shop' : 'shops'}`;
  const calls = [`You.com web search · "${text}" · ${COUNTRIES[country(q)]} · ${shops(all)}`];
  if (own) calls.push(`${sites.join(', ')} · ${ownList.length} products`);
  if (local) calls.push(`${COUNTRIES[country(q)]} clothing shops · ${local.data.shops} ${local.data.shops === 1 ? 'shop' : 'shops'}, ${local.data.products.length} products`);
  return {
    body: { products, pagination: { currentPage: page, totalResults: found.length, filteredResults: products.length, hasNextPage: found.length > 0 && page < 4 } },
    meta: { calls, cached: all.cached && (own?.cached ?? true) && (local?.cached ?? true), ms: Math.max(all.ms, own?.ms || 0, local?.ms || 0) },
  };
}
const youFeed = (name) => (q) => youProducts(q, wording(q, FEED_WORD[name]), name);
const youSearch = (q) => youProducts(q, wording(q, searchText(q)));

async function youDetail(q) {
  const { data, cached, ms } = await you.productPage(q.pageToken);
  return { body: data, meta: { calls: ['You.com page extract · the shop’s own page'], cached, ms } };
}

// You.com's image search finds nothing for some long wordings, such as "Zendaya red carpet full body image recent".
// Then it tries once more without the filler words: "Zendaya red carpet".
export const shorterImageQuery = (text) => text.replace(/\b(recent|images?|full|body|length|look|solo|standing|style|show)\b/gi, ' ').replace(/\s+/g, ' ').trim();
// You.com has no price comparison: one more search for the brand and name finds other shops with the same item.
async function youMoreStores(q) {
  const { data, cached, ms } = await you.otherStores(q.nextPageToken);
  return { body: { stores: data.stores, totalStores: data.stores.length, storesNextPageToken: null }, meta: { calls: [`You.com web search · "${data.text}" · same item in other shops · ${data.stores.length} found`], cached, ms } };
}

// When FitCheck's wording leaves too few portrait photos on You.com (it returns many landscape shots and
// collages for "full body"), one more search with "full length" wording tops the feed up.
const TOP_UP_BELOW = 24;
const TOP_UP = {
  celebrities: (q) => `${q.sex === 'male' ? 'male' : 'female'} celebrity red carpet look ${place(q)} full length`,
  fashionWeekFeed: (q) => join(gender(q), place(q), 'fashion week runway look full length'),
  fashionWeekSearch: (q) => IMAGE_QUERIES.fashionWeekSearch(q).replace('runway show full body', 'runway look full length'),
  events: (q) => join(place(q), gender(q), 'celebrities red carpet event look full length'),
  influencersFeed: (q) => join(gender(q), 'fashion influencer', place(q), 'street style outfit full length'),
};

async function youPhotos(q, text, kind) {
  let used = text;
  let { data, cached, ms } = await you.checkedPhotoSearch(text);
  const shorter = shorterImageQuery(text);
  if (!data.found && shorter && shorter !== text) {
    used = shorter;
    const retry = await you.checkedPhotoSearch(used);
    ({ data } = retry);
    cached = cached && retry.cached;
    ms += retry.ms;
  }
  let photos = data.photos;
  let topUp = null;
  if (photos.length < TOP_UP_BELOW && TOP_UP[kind]) {
    const more = await you.checkedPhotoSearch(TOP_UP[kind](q)).catch(() => null);
    if (more) {
      const seen = new Set(photos.map((p) => p.originalUrl));
      const extra = more.data.photos.filter((p) => !seen.has(p.originalUrl));
      photos = [...photos, ...extra];
      topUp = `only ${data.photos.length} kept, topped up with "${TOP_UP[kind](q)}" · +${extra.length}`;
      cached = cached && more.cached;
      ms += more.ms;
    }
  }
  const { list, other } = byGender(photos, q, kind);
  const d = data.dropped;
  const calls = [
    `You.com image search · "${text}"`,
    ...(used !== text ? [`nothing found, tried "${used}"`] : []),
    `${data.found} found · kept ${data.photos.length} portrait ${you.MIN_PHOTO_HEIGHT}px+ (dropped ${d.landscape} landscape, ${d.small} small, ${d.blocked} that won't load)`,
    ...(topUp ? [topUp] : []),
    ...(other ? [`${other} of the other gender dropped`] : []),
  ];
  return { body: { query: used, images: list, totalResults: list.length }, meta: { calls, cached, ms } };
}

const onYou = {
  'GET /api/products/feed/trending': youFeed('trending'),
  'GET /api/products/feed/new-arrivals': youFeed('new-arrivals'),
  'GET /api/products/feed/on-sale': youFeed('on-sale'),
  'GET /api/products/search': youSearch,
  'GET /api/products/immersive-detail': youDetail,
  ...Object.fromEntries(Object.entries(IMAGE_ROUTES).map(([route, kind]) => [route, (q) => youPhotos(q, IMAGE_QUERIES[kind](q), kind)])),
  'GET /api/products/immersive-detail/more-stores': youMoreStores,
};

const local = (fn) => async (q) => ({ body: await fn(q), meta: { calls: [], cached: true, ms: 0 } });

const onGoogle = {
  'GET /api/products/feed/trending': feed('trending'),
  'GET /api/products/feed/new-arrivals': feed('new-arrivals'),
  'GET /api/products/feed/on-sale': feed('on-sale'),
  'GET /api/products/search': searchProducts,
  'GET /api/products/immersive-detail': immersiveDetail,
  'GET /api/products/immersive-detail/more-stores': moreStores,
  ...Object.fromEntries(Object.entries(IMAGE_ROUTES).map(([route, kind]) => [route, (q) => images(q, IMAGE_QUERIES[kind](q), kind)])),
  'POST /api/lens/analyze': analyzeLens,
  'GET /api/lens/scans': local(() => ({ scans })),
  'GET /api/demo/status': local(async (q) => ({ left: q.provider === 'you' ? null : await (onSerpApi(q) ? serpApi.searchesLeft() : searchApi.creditsLeft()) })),
  // A saved measurement, so opening the page costs nothing.
  'GET /api/demo/case-studies': local(async () => JSON.parse(await fs.readFile(new URL('./case-studies.json', import.meta.url), 'utf8'))),
  'GET /api/demo/filters': local(() => ({ types: TYPES, colours: COLOURS, styles: STYLES })),
};

/** The route for this request, on the provider it asks for. */
export function findRoute(name, input) {
  if (!Object.hasOwn(onGoogle, name)) return null;
  return input.provider === 'you' && Object.hasOwn(onYou, name) ? onYou[name] : onGoogle[name];
}
