// The only file that talks to You.com. It has no shopping API, so products are read from the
// shops' own pages: a web search finds shop pages, and each page carries its products as
// schema.org data (the same data shops publish for search engines).
import fs from 'node:fs';
import { remember, UpstreamError } from './cache.mjs';
import { photoSize } from './image-size.mjs';
import { hostOf, isClothing, isOpenWeb, isResale } from './mappers.mjs';

export const MARKETS = {
  us: ['US', 'USD'], uk: ['GB', 'GBP'], ca: ['CA', 'CAD'], au: ['AU', 'AUD'], in: ['IN', 'INR'], ae: ['AE', 'AED'], fr: ['FR', 'EUR'], de: ['DE', 'EUR'],
};
const PAGES_PER_SEARCH = 40;
const { sites: SITES, retailers: RETAILERS, secondhand: SECOND_HAND = [] } = JSON.parse(fs.readFileSync(new URL('./brand-sites.json', import.meta.url), 'utf8'));
const COUNTRY_SHOPS = JSON.parse(fs.readFileSync(new URL('./country-shops.json', import.meta.url), 'utf8')).shops;
/** The country's main clothing shops, searched as well for more shops per page (lib/country-shops.json). */
export const countryShops = (market) => COUNTRY_SHOPS[market] || [];
const onSite = (url, domains) => {
  const host = hostOf(url);
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
};
/** Is this link on the brand's own website, or on an official luxury retailer such as Net-a-Porter? */
export const isBrandSite = (url, brand) => onSite(url, brandSites(brand));
export const isOfficialRetailer = (url) => onSite(url, RETAILERS);
/** A second-hand or rental shop (Joli Closet, Pickle, My Almari…): kept, but after shops selling new items. */
export const isSecondHand = (url) => onSite(url, SECOND_HAND);
// FitCheck's brand list (lib/brands.json) and the own websites found for it (lib/brand-sites-found.json).
const BRANDS = JSON.parse(fs.readFileSync(new URL('./brands.json', import.meta.url), 'utf8'));
const FOUND = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('./brand-sites-found.json', import.meta.url), 'utf8'));
  } catch {
    return { sites: {}, complete: false };
  }
})();
// "fr.maje.com" is Maje's French shop; the whole site is maje.com.
const rootSite = (d) => (/^([a-z]{2}(-[a-z]{2})?|en|www\d?)\.[^.]+\.[a-z.]+$/.test(d) ? d.replace(/^[^.]+\./, '') : d);
const KNOWN = new Set(BRANDS.brands.map((b) => b.toLowerCase()));

/** The brand's own websites, e.g. gucci.com for Gucci: the hand-made list, then the found ones, then a guess. */
export const brandSites = (brand) => {
  const key = String(brand || '').trim().toLowerCase();
  if (SITES[key]) return SITES[key];
  if (FOUND.sites[key]) return FOUND.sites[key].map(rootSite);
  // A FitCheck brand that was checked and has no site of its own: no guess, so no wasted search.
  if (KNOWN.has(key) && FOUND.complete) return [];
  const guess = key.normalize('NFD').replace(/[^a-z0-9]/g, '');
  return guess.length > 2 ? [`${guess}.com`] : [];
};

const phrase = (t) => ` ${String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '').replace(/[^a-z0-9&]+/g, ' ').trim()} `;
// Well-known brands named like ordinary words, which still count when typed in a search.
const WORD_BRANDS = ['coach', 'diesel', 'guess', 'gap', 'oasis', 'replay', 'monki', 'boss', 'mango', 'next', 'reserved', 'express'];
const COMMON = new Set(BRANDS.words);
// Brand names made only of everyday clothing words ("Little Black Dress") read as a search, not a brand.
const CLOTHING_WORDS = new Set(('little big new old the a of and & black white red blue green pink grey gray brown beige navy yellow orange purple gold silver '
  + 'dress dresses shirt shirts top tops tee t jeans denim jacket coat skirt pants trousers shorts suit blazer hoodie sweater knit knitwear cardigan '
  + 'saree sari kurta kurti lehenga gown maxi midi mini long short slim fit oversized summer winter spring autumn party wear casual formal linen '
  + 'cotton silk wool satin leather lace floral print basic basics classic vintage street style fashion women men kids girl girls boy boys lady ladies '
  + 'arrival arrivals sale trending trend collection edit outfit outfits look looks wardrobe').split(' '));
// Every brand that counts when typed: the hand-made list, word-like well-known ones, and FitCheck's list minus
// ordinary words, numbers and names under 3 letters.
const TYPED = [...new Map([
  ...BRANDS.brands.filter((b) => !COMMON.has(b) && /[a-z]/i.test(b) && phrase(b).trim().length >= 3 && !phrase(b).trim().split(' ').every((w) => CLOTHING_WORDS.has(w))).map((b) => b.toLowerCase()),
  ...WORD_BRANDS, ...Object.keys(SITES),
].map((name) => [phrase(name), name]))];

// The same names written without spaces ("justfab" for JUST FAB, "acnestudios"), for names of 5+ letters.
const SQUASHED = new Map(TYPED.map(([p, name]) => [p.replace(/[^a-z0-9]/g, ''), name]).filter(([k]) => k.length >= 5));

/** A brand named in typed words, such as "gucci" in "gucci shirts" or "biba" in "biba kurta". The longest name wins. */
export const brandIn = (text) => {
  const words = phrase(text);
  let best = null;
  for (const [p, name] of TYPED) if (words.includes(p) && (!best || p.length > best[0].length)) best = [p, name];
  if (best) return best[1];
  const list = words.trim().split(' ');
  for (let i = 0; i < list.length; i++) {
    for (const n of [2, 1]) {
      const name = SQUASHED.get(list.slice(i, i + n).join(''));
      if (name && list.slice(i, i + n).length === n) return name;
    }
  }
  return null;
};
// FitCheck's own filter lets through accessories whose names have no blocked word. On You.com the
// shop's own section (…/bags/…, category "Shoes") and a few more words catch those.
const NOT_CLOTHES_WORDS = /\b(strap|card ?case|card ?holder|cardholder|wallets?|clutch|pouch|belts?|scarf|scarves|gloves|mittens|flats|ballerinas?|mules|slides|sliders|sandals|sneakers?|trainers|loafers|pumps|heels|espadrilles|tote|backpack|key ?ring|sunglasses|perfume|fragrance|eau de|lipstick|necklace|earrings|bracelet|beanie|socks|hats?|caps?(?! sleeve))\b/i;
const NOT_CLOTHES_PLACES = /(bags|handbags|shoes|footwear|sneakers|accessor|jewel|beauty|fragrance|perfume|makeup|wallet|small-leather|eyewear|sunglass|watches|home)/i;
const pathOf = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
};
const isAccessory = (title, url, category) => NOT_CLOTHES_WORDS.test(title) || NOT_CLOTHES_PLACES.test(`${category || ''} ${pathOf(url)}`);

const PER_SHOP = 16;
const FEW = 12;
// Price-comparison sites list other shops' products, and their links open the comparison site
// instead of the product. They are kept, but come after every real shop.
const COMPARISON = /^(stylight|lyst|fashiola|modesens|stylemi|shopstyle|glami|shopalike|ladenzeile|pricerunner|idealo|kelkoo|shopping|editorialist|stylesnooper|lovethesales|fashionphile)$/;
export const isComparison = (u) => COMPARISON.test(site(/^https?:/.test(u) ? u : `https://${u}`));
// Shopping articles list products too, but the links are adverts, not the shop's own page.
const MEDIA = /(^|\.)(cnn|thecut|nymag|forbes|businessinsider|yahoo|people|vogue|glamour|elle|instyle|whowhatwear|nytimes|today|usatoday|buzzfeed|harpersbazaar|cosmopolitan|independent|telegraph|thesun|dailymail)\./i;
// "us.boohoo.com" and "www.boohoo.com" are the same shop.
const site = (u) => hostOf(u).split('.').slice(-3).filter((w) => !/^(co|com|www2?|us|uk|en|fr|de|m|app|shop)$/.test(w))[0];

// You.com sometimes times out (504) on a busy moment, so a timed-out search is tried once more.
async function request(url, options = {}) {
  try {
    return await requestOnce(url, options);
  } catch (e) {
    if (e.status !== 504) throw e;
    return requestOnce(url, options);
  }
}

async function requestOnce(url, { body, timeout = 40_000 } = {}) {
  const key = process.env.YOUCOM_KEY;
  if (!key) throw new UpstreamError('YOUCOM_KEY is missing. Add it to .env and restart.', 500);
  let res;
  let data;
  try {
    res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-API-Key': key, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    data = await res.json().catch(() => null);
  } catch (e) {
    throw new UpstreamError(e.name === 'TimeoutError' ? 'You.com took too long to answer. Try again.' : 'Could not reach You.com.', 504);
  }
  if (res.ok && data) return data;
  if (res.status === 401 || res.status === 403) throw new UpstreamError('You.com rejected the API key.', 502);
  if (res.status === 402) throw new UpstreamError('Out of You.com credits.', 402);
  if (res.status === 429) throw new UpstreamError('Too many You.com searches at once. Wait a moment.', 429);
  throw new UpstreamError(`You.com returned ${res.status}.`, res.status === 504 ? 504 : 502);
}

const list = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
const isType = (n, ...types) => list(n?.['@type']).some((t) => types.includes(String(t).split('/').pop()));
const decode = (s) =>
  String(s ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(x?)([0-9a-f]+);/gi, (m, x, n) => {
      const c = parseInt(n, x ? 16 : 10);
      return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ' ';
    })
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();

/** Every Product on the page, in page order. */
export function productNodes(html) {
  const found = [];
  const walk = (n, depth) => {
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    if (!n || typeof n !== 'object' || depth > 12) return;
    if (isType(n, 'Product', 'ProductGroup')) return void found.push(n);
    for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item', 'itemOffered']) walk(n[k], depth + 1);
  };
  for (const m of String(html || '').matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]), 0);
    } catch {
      // A broken block on one page must not lose the others.
    }
  }
  return found;
}

const absolute = (u, base) => {
  const s = String(u || '').trim();
  if (!s) return null;
  try {
    // Some shops leave out "https://" and write "www.shop.com/…".
    const url = new URL(/^www\./i.test(s) ? `https://${s}` : s, base);
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
};
const imagesOf = (n, base) => [...new Set(list(n.image).map((i) => absolute(typeof i === 'string' ? i : i?.url || i?.contentUrl, base)).filter(Boolean))];
const number = (v) => {
  const text = String(v ?? '').trim();
  // "1,281.50", "1.281,50" and the "1.281" some shops publish for 1281.
  const plain = /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(text) ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,(?=\d{3})/g, '').replace(',', '.');
  const n = parseFloat(plain);
  return n > 0 ? n : null;
};
const offersOf = (n) => [...list(n.offers), ...list(n.hasVariant).flatMap((v) => list(v.offers))].flatMap((o) => (list(o?.offers).length ? [o, ...list(o.offers)] : [o])).filter(Boolean);
function priceOf(n, currency) {
  for (const o of offersOf(n)) {
    const specs = list(o.priceSpecification);
    const was = specs.find((s) => /Strikethrough|ListPrice|SRP|MSRP/i.test(s.priceType || ''));
    const now = specs.find((s) => s !== was);
    if ((o.priceCurrency || now?.priceCurrency) !== currency) continue;
    const price = number(o.price) ?? number(o.lowPrice) ?? number(now?.price);
    if (price >= 2) return { price, oldPrice: number(was?.price) > price ? number(was.price) : null };
  }
  return null;
}
const money = (n, currency, display = 'narrowSymbol') => new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: display, minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);

/** "Banana Republic" from the page itself, or a tidy version of its address. */
export function shopName(html, url, brand) {
  const tag = String(html || '').match(/<meta[^>]+og:site_name[^>]*>/i)?.[0];
  const name = decode(tag?.match(/content=(["'])(.*?)\1/i)?.[2]).replace(/[®™]/g, '').trim();
  if (name && name.length <= 28) return name;
  const word = hostOf(url).replace(/^(www2?|shop|m|app|[a-z]{2})\.(?=[^.]+\.)/, '').split('.')[0];
  // "thenorthface" is written out as "The North Face" in the page title or the brand.
  const squash = (t) => t.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  const title = decode(String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  const written = [...title.split(/\s[|–—:-]\s/), brand || ''].map((t) => t.trim()).find((t) => squash(t) === word);
  return written || word.charAt(0).toUpperCase() + word.slice(1);
}

export const packProduct = (p) => Buffer.from(JSON.stringify(p)).toString('base64url');
export function unpackProduct(token) {
  try {
    const p = JSON.parse(Buffer.from(String(token), 'base64url').toString());
    if (typeof p.url === 'string' && p.url.startsWith('https://') && typeof p.title === 'string' && MARKETS[p.market]) return p;
  } catch {
    // Falls through to null.
  }
  return null;
}

export function toProducts(html, pageUrl, market) {
  const listed = fromSchema(html, pageUrl, market);
  if (listed.length) return listed;
  const cards = fromCards(html, pageUrl, market);
  return cards.length ? cards : fromLinks(html, pageUrl, market);
}

function fromSchema(html, pageUrl, market) {
  const currency = MARKETS[market][1];
  const nodes = productNodes(html);
  const brand = nodes[0]?.brand;
  const source = shopName(html, pageUrl, decode(typeof brand === 'object' ? brand?.name : brand));
  if (isResale(source) || isResale(hostOf(pageUrl)) || MEDIA.test(hostOf(pageUrl))) return [];
  return nodes.flatMap((n) => {
    const title = decode(n.name).replace(/ - size \S+$/i, '');
    const image = imagesOf(n, pageUrl)[0];
    const url = absolute(n.url || offersOf(n).find((o) => o.url)?.url || n['@id'], pageUrl);
    const cost = priceOf(n, currency);
    if (!title || !image || !url || !cost || !isClothing(title) || isAccessory(title, url, decode(n.category)) || site(url) !== site(pageUrl)) return [];
    const { price, oldPrice } = cost;
    const priceWithCurrency = money(price, currency);
    const off = oldPrice ? Math.round((1 - price / oldPrice) * 100) : 0;
    const rating = number(n.aggregateRating?.ratingValue);
    const maker = decode(typeof n.brand === 'object' ? n.brand?.name : n.brand);
    return [{
      brand: maker || null, color: decode(typeof n.color === 'object' ? n.color?.name : n.color) || null,
      id: url.split('#')[0], type: 'search', position: null, productId: n.sku ? String(n.sku) : null, title, productLink: url,
      immersiveProductPageToken: packProduct({ url, title, image, source, priceWithCurrency, market, ...(maker && { brand: maker }) }),
      source, sourceIcon: null, priceWithCurrency, price, oldPrice, oldPriceWithCurrency: oldPrice ? money(oldPrice, currency) : null,
      rating: rating && rating <= 5 ? Math.round(rating * 10) / 10 : null, reviews: number(n.aggregateRating?.reviewCount ?? n.aggregateRating?.ratingCount),
      thumbnail: image, images: [image], tag: off > 0 ? `${off}% OFF` : null, delivery: null, extensions: [],
    }];
  });
}

const SYMBOLS = { USD: '\\$', CAD: '\\$', AUD: '\\$', GBP: '£', EUR: '€|EUR', INR: '₹|Rs\\.?', AED: 'AED|د\\.إ' };
// A price with its currency before ("€29.99", "AED 199") or after ("29,99 €", "199 AED"), as shops in Europe write it.
// Euros and dirhams are often written after the number; ₹, $ and £ never are, and reading "after" there turns a
// review count next to a price ("46,407 ₹449") into the price.
const AFTER = new Set(['EUR', 'AED']);
const priceWith = (currency) => new RegExp(AFTER.has(currency)
  ? `(?:${SYMBOLS[currency]})\\s?(\\d[\\d.,]*)|(\\d(?:[\\d.,]*\\d)?)\\s?(?:${SYMBOLS[currency]})`
  : `(?:${SYMBOLS[currency]})\\s?(\\d[\\d.,]*)`, 'g');
/**
 * Some shops, such as Gucci, publish no product data, but each product card is a link whose label
 * reads "Name, $2,100" with the photo inside. Used only when a page has no product data at all.
 */
export function fromCards(html, pageUrl, market) {
  const currency = MARKETS[market][1];
  const source = shopName(html, pageUrl);
  if (isResale(source) || MEDIA.test(hostOf(pageUrl))) return [];
  const text = String(html || '');
  const after = AFTER.has(currency) ? `|([\\d.,]+)\\s?(?:${SYMBOLS[currency]})` : '';
  const label = new RegExp(`<a\\b[^>]*aria-label="([^"]{3,160}?),\\s*(?:(?:${SYMBOLS[currency]})\\s?([\\d.,]+)${after})"[^>]*>`, 'g');
  const out = [];
  for (const m of text.matchAll(label)) {
    const end = text.indexOf('</a>', m.index);
    const card = text.slice(m.index, end > 0 ? end : m.index + 4000);
    const url = absolute(decode(m[0].match(/href="([^"]+)"/)?.[1]), pageUrl);
    const image = absolute(decode(card.match(/<img[^>]+?(?:data-src|src)="([^"]+)"/)?.[1]), pageUrl);
    const title = decode(m[1]);
    const price = number(m[2] ?? m[3]);
    if (!url || !image || !(price >= 2) || !isClothing(title) || isAccessory(title, url) || site(url) !== site(pageUrl)) continue;
    const priceWithCurrency = money(price, currency);
    out.push({
      brand: null, color: null, id: url.split('#')[0], type: 'search', position: null, productId: null, title, productLink: url,
      immersiveProductPageToken: packProduct({ url, title, image, source, priceWithCurrency, market }),
      source, sourceIcon: null, priceWithCurrency, price, oldPrice: null, oldPriceWithCurrency: null, rating: null, reviews: null,
      thumbnail: image, images: [image], tag: null, delivery: null, extensions: [],
    });
  }
  return out;
}

// Links that open one product: Shopify "/products/…", Amazon "/dp/…", "/product/…", "/p/…", "…/buy",
// ASOS "/prd/123", Zalando "…-tob21n138-k11.html", H&M, Zara and Mango codes such as "…_87054015.html",
// Reformation "/products/name/1315423SVN.html", Mango "/p/women/…/37044069/99/00" and Magento shops' long
// product names such as Zimmermann's "/us/dresses/clash-bow-mini-dress-red.html". A link only counts when its
// card also has a photo and a price, so menu links that happen to match are skipped.
// Luxury: Versace "/…/greca-earrings-gold/1018958-1A00620_3J000.html", Fendi "/…/dress-ivory-chiffon-dress-fdd687amvif0qm0"
// and Chanel "/fashion/p/P84166K12268U7640/midi-dress-cotton/".
const PRODUCT_PATH = /\/[^/]*\d{6,}[^/]*\.html$|-(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{12,}\/?$|\/p\/P[A-Z0-9]{10,}\/[^/]+\/?$|\/products?\/[^/]+(\/[^/]+\.html)?\/?$|\/dp\/[A-Z0-9]{10}(\/|$)|\/p\/[\w-]+(\/[\w-]*\d[\w-]*)?\/?$|\/p\/(?:[^/]+\/)*[^/]*\d{6,}(?:\/\d+)*\/?$|\/[a-z0-9]+(?:-[a-z0-9]+){3,}\.html$|\/\d{5,}\/buy\/?$|-p-[A-Za-z0-9]+\/?$|\/prd\/\d+|-[a-z0-9]{9}-[a-z0-9]{3}\.html$|[-_.]p?\d{6,}\.html$|\/p-\d{6,}\//i;
const productKey = (u) => {
  const url = new URL(u);
  const asin = url.pathname.match(/\/dp\/([A-Z0-9]{10})/)?.[1];
  return asin ? `${url.origin}/dp/${asin}` : `${url.origin}${url.pathname.replace(/\/$/, '')}`;
};
const textOf = (h) => decode(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}=(["'])(.*?)\\1`, 'i'))?.[2];

// An image with a source that isn't an ad tracker (1-pixel images and ad servers).
const isPhoto = (t) => /\s(data-)?(src|srcset)=/i.test(t) && !/\s(width|height)=["']?[01]["'\s/>]|sponsored-ads|\/imp\?|pixel|beacon/i.test(t);

/** The srcset size nearest 600 pixels wide, or the plain src. */
function photoOf(img, pageUrl) {
  const sizes = (attr(img, 'srcset') || attr(img, 'data-srcset') || '').split(/,\s+/).map((e) => e.trim().split(/\s+/)).map(([u, w]) => ({ u, w: parseInt(w, 10) || 0 }));
  const fit = sizes.filter((x) => x.w >= 400).sort((a, b) => a.w - b.w)[0] || sizes.sort((a, b) => b.w - a.w)[0];
  const pick = [attr(img, 'src'), attr(img, 'data-src'), fit?.u].find((u) => u && !/^data:|\.svg(\?|$)|placeholder|blank\.|\{width\}/i.test(u)) || fit?.u;
  return absolute(decode(pick || '').replace('{width}', '600'), pageUrl);
}

/**
 * Most shops in India, and many elsewhere, list products as plain cards: a link to the product with
 * its photo, name and price nearby. The page is cut wherever the product link changes, and each product
 * takes its first piece that holds both a photo and a price, which skips banners that link to it.
 * Used only when a page has neither product data nor labelled cards, and only when it holds 3 or more.
 */
export function fromLinks(html, pageUrl, market) {
  const currency = MARKETS[market][1];
  const source = shopName(html, pageUrl);
  if (isResale(source) || isResale(hostOf(pageUrl)) || MEDIA.test(hostOf(pageUrl))) return [];
  const text = String(html || '').replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, '');
  const symbol = priceWith(currency);
  const pieces = [];
  const products = new Map();
  for (const m of text.matchAll(/<a\b[^>]*\shref=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = absolute(decode(m[2]), pageUrl);
    if (!url || site(url) !== site(pageUrl) || !PRODUCT_PATH.test(new URL(url).pathname)) continue;
    const key = productKey(url);
    if (pieces.at(-1)?.key !== key) pieces.push({ key, at: m.index });
    if (!products.has(key)) products.set(key, { names: [], imgs: [], piece: null });
    products.get(key).imgs.push(...[...m[3].matchAll(/<img\b[^>]*>/gi)].map((t) => ({ at: m.index, tag: t[0] })).filter((t) => isPhoto(t.tag)));
    // A link around the whole card also holds the price and badges: its name is the text before the price.
    const label = textOf(m[3]).split(priceWith(currency))[0].replace(/^((★\s*[\d.]+|new|sale|bestseller|trending|shop|buy|view|similar:?)\s+)+/i, '').replace(/\s*[→›»]$/, '').trim();
    products.get(key).names.push(label, decode(attr(m[0], 'title') || ''));
  }
  pieces.forEach((piece, i) => {
    const p = products.get(piece.key);
    if (p.piece) return;
    const end = Math.min(pieces[i + 1]?.at ?? Infinity, piece.at + 25_000);
    const body = text.slice(piece.at, end);
    const prices = [...textOf(body).matchAll(symbol)].slice(0, 2).map((m) => number(m[1] ?? m[2])).filter((n) => n >= 2);
    if (!prices.length) return;
    const own = p.imgs.find((t) => t.at >= piece.at && t.at < end)?.tag;
    p.piece = { prices, own, near: [...body.matchAll(/<img\b[^>]*>/gi)].map((t) => t[0]).find(isPhoto) };
  });
  const alt = (img) => decode(attr(img || '', 'alt') || '').replace(/\s*\.\.\.$/, '');
  const words = (t) => new Set(t.toLowerCase().match(/[a-z]{3,}/g) || []);
  // A photo whose description shares at least 3 words, or all of them, with the product's name.
  const matches = (img, title) => {
    const a = words(alt(img));
    const shared = [...a].filter((w) => words(title).has(w)).length;
    return a.size > 0 && shared >= Math.min(3, a.size);
  };
  const out = [];
  for (const [url, { names, imgs, piece }] of products) {
    if (!piece) continue;
    // The link's own text names the product; a photo's description ("Close-up of a model wearing…") is the fallback.
    const longest = (list) => list.filter((n) => n.length >= 6 && n.length <= 200).sort((a, b) => b.length - a.length)[0];
    // Carousel labels hidden in the link or photo text ("… dress image 4", "photo 2 of 5") are dropped.
    const title = (longest(names) || longest(imgs.map((t) => alt(t.tag))) || '').replace(/\s+(image|photo|picture|slide)\s*\d+(\s*(of|\/)\s*\d+)?$/i, '').trim();
    if (!title) continue;
    // Its own photo in the priced card, else its own photo elsewhere when the description fits, else one nearby.
    const near = piece.near && (!alt(piece.near) || matches(piece.near, title)) ? piece.near : null;
    const img = piece.own || imgs.map((t) => t.tag).find((t) => matches(t, title)) || near;
    const image = img && photoOf(img, pageUrl);
    if (!image || !isClothing(title) || isAccessory(title, url)) continue;
    const now = Math.min(...piece.prices);
    const was = piece.prices.length === 2 && piece.prices[1] > now ? piece.prices[1] : null;
    const priceWithCurrency = money(now, currency);
    out.push({
      brand: null, color: null, id: url, type: 'search', position: null, productId: null, title, productLink: url,
      immersiveProductPageToken: packProduct({ url, title, image, source, priceWithCurrency, market }),
      source, sourceIcon: null, priceWithCurrency, price: now, oldPrice: was, oldPriceWithCurrency: was ? money(was, currency) : null,
      rating: null, reviews: null, thumbnail: image, images: [image], tag: was ? `${Math.round((1 - now / was) * 100)}% OFF` : null, delivery: null, extensions: [],
    });
  }
  return out.length >= 3 ? out : [];
}

/**
 * Mixes several searches' products into one list, taking one product from each shop in turn. Nothing is dropped,
 * only ordered: first up to 6 products from every real shop (local currency, then other countries' pages), so a
 * page shows many shops; then each shop's remaining products; comparison sites always last.
 */
const FIRST_ROUND = 6;
export function blend(...lists) {
  const all = lists.flat();
  const byShop = (items) => {
    const shops = new Map();
    for (const p of items) shops.set(site(p.productLink), [...(shops.get(site(p.productLink)) || []), p]);
    return [...shops.values()].map((g) => g.slice(0, PER_SHOP));
  };
  const real = all.filter((p) => !isComparison(p.productLink));
  const local = byShop(real.filter((p) => !p.foreign));
  const away = byShop(real.filter((p) => p.foreign));
  return mix([
    ...mix(local.map((g) => g.slice(0, FIRST_ROUND))), ...mix(away.map((g) => g.slice(0, FIRST_ROUND))),
    ...mix(local.map((g) => g.slice(FIRST_ROUND))), ...mix(away.map((g) => g.slice(FIRST_ROUND))),
    ...mix(byShop(all.filter((p) => isComparison(p.productLink)))),
  ].map((p) => [p]));
}

/** Takes one product from each group in turn, so no single shop fills the page. */
export function mix(groups) {
  const seen = new Set();
  const out = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) {
    for (const g of groups) {
      const p = g[i];
      if (p && !seen.has(p.id) && !seen.has(p.thumbnail)) {
        seen.add(p.id).add(p.thumbnail);
        out.push(p);
      }
    }
  }
  return out;
}

async function readShops(text, market, page, extraction, domains) {
  const [country] = MARKETS[market];
  const { count, ...rest } = extraction;
  const data = await request('https://ydc-index.io/v1/search', {
    body: { query: text, count, offset: page > 1 ? page - 1 : undefined, country, ...(domains && { include_domains: domains }), ...rest },
  });
  const shops = new Map();
  for (const p of data.results?.web || []) {
    let products = toProducts(p.contents?.html, p.url, market);
    // You.com often returns a shop's page for another country, such as gucci.com/us for the UAE. Those products
    // are kept in that page's own currency, shown as "USD 199", and listed after the local ones.
    const other = products.length ? null : pageCurrencyMarket(p.contents?.html) || pageMarket(p.url);
    if (other && MARKETS[other][1] !== MARKETS[market][1]) {
      const currency = MARKETS[other][1];
      products = toProducts(p.contents?.html, p.url, other).map((x) => ({
        ...x, foreign: true, priceWithCurrency: money(x.price, currency, 'code'), oldPriceWithCurrency: x.oldPrice ? money(x.oldPrice, currency, 'code') : null,
      }));
    }
    if (products.length) shops.set(hostOf(p.url), [...(shops.get(hostOf(p.url)) || []), ...products]);
  }
  return shops;
}

// A market for each currency, so a page can be read in the currency it actually shows.
const MARKET_FOR = { USD: 'us', GBP: 'uk', CAD: 'ca', AUD: 'au', INR: 'in', AED: 'ae', EUR: 'de' };
/**
 * The currency a shop page shows, from its own code: Shopify's active currency, the page's price currency, or
 * the currency code it mentions most. A ".com" shop can sell in euros (mexx.com), so this beats the address.
 */
export function pageCurrencyMarket(html) {
  const text = String(html || '');
  const said = text.match(/Shopify\.currency\s*=\s*\{\s*"active"\s*:\s*"([A-Z]{3})"/)?.[1]
    || text.match(/og:price:currency"\s+content="([A-Z]{3})"/)?.[1];
  if (said) return MARKET_FOR[said] || null;
  const counts = {};
  for (const m of text.matchAll(/"(?:priceCurrency|currency|currencyCode)"\s*:\s*"([A-Z]{3})"/g)) counts[m[1]] = (counts[m[1]] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  return (top && MARKET_FOR[top]) || null;
}

// The country a shop page sells to, from its address: "bonprix.de", "gucci.com/uk/en_gb/…", "shop.mango.com/gb/en/…",
// "us.shein.com". A plain ".com" with no country in it is the US. Countries the demo doesn't cover give null.
const COUNTRY_CODES = { us: 'us', uk: 'uk', gb: 'uk', ca: 'ca', au: 'au', in: 'in', ae: 'ae', fr: 'fr', de: 'de' };
const LANGUAGES = /^(en|es|it|nl|pt|ja|zh|ko|ar|sv|da|pl|ru|tr)$/;
export function pageMarket(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const tld = host.match(/\.(co\.uk|uk|de|fr|co\.in|in|ae|ca|com\.au|au)$/)?.[1];
  if (tld) return COUNTRY_CODES[tld.split('.').pop()] || (tld === 'co.uk' ? 'uk' : null);
  const first = u.pathname.toLowerCase().split('/')[1] || '';
  const code = first.match(/^[a-z]{2}[-_]([a-z]{2})$/)?.[1] || first.match(/^([a-z]{2})$/)?.[1];
  if (code && COUNTRY_CODES[code]) return COUNTRY_CODES[code];
  if (code && !LANGUAGES.test(code)) return null;
  const sub = host.match(/^([a-z]{2})\./)?.[1];
  if (sub && COUNTRY_CODES[sub]) return COUNTRY_CODES[sub];
  if (sub && !LANGUAGES.test(sub) && sub !== 'm') return null;
  return /\.(com|net|co|shop|store)$/.test(host) ? 'us' : null;
}

/**
 * One web search, turned into products. It reads You.com's saved copies of 40 shop pages
 * (about 3 seconds), and opens 20 more live only when those hold too few shops or products.
 */
export function shopSearch(text, market, page = 1, domains) {
  const full = (source) => ({ extraction_mode: 'full_page', extraction_source: source, full_page: { extraction_formats: ['html'] } });
  const groups = (shops) => [...shops.values()].map((g) => mix([g]).slice(0, PER_SHOP));
  return remember(['you-shop-13', text, market, page, ...(domains ? [domains] : [])], async () => {
    let shops = await readShops(text, market, page, { count: domains ? 20 : PAGES_PER_SEARCH, extraction: full('cache') }, domains);
    // Only real shops in the local currency count here: comparison sites and other countries' pages never stop
    // a look for more local shops.
    const real = () => new Map([...shops].filter(([host]) => !isComparison(host)));
    const local = () => new Map([...real()].map(([h, g]) => [h, g.filter((p) => !p.foreign)]).filter(([, g]) => g.length));
    // A search limited to one brand's site always has one shop, so only the number of products counts.
    if ((!domains && local().size < 3) || mix(groups(local())).length < FEW) {
      const live = await readShops(text, market, page, { count: domains ? 10 : 20, crawl_timeout: 8, extraction: full('blend') }, domains).catch(() => new Map());
      shops = new Map([...shops, ...live]);
    }
    // Real shops first, then comparison sites. Within each, local-currency products come before other countries'.
    const comparison = new Map([...shops].filter(([host]) => isComparison(host)));
    const ordered = (list) => {
      const part = (away) => new Map([...list].map(([h, g]) => [h, g.filter((p) => !!p.foreign === away)]).filter(([, g]) => g.length));
      return [...mix(groups(part(false))), ...mix(groups(part(true)))];
    };
    return { shops: shops.size, products: [...ordered(real()), ...ordered(comparison)] };
  });
}

const STOP_WORDS = new Set(['women', 'womens', 'woman', 'men', 'mens', 'man', 'with', 'and', 'the', 'for', 'new', 'size', 'colour', 'color']);
// "Embroidered piqué polo shirts" and "embroidery pique polo shirt" give the same words.
const nameWords = (t) => new Set(String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z]{3,}/g)?.filter((w) => !STOP_WORDS.has(w))
  .map((w) => w.replace(/(ery|ed|ing|es|s)$/, '')) || []);
/** How alike two product names are: the share of the shorter name's words found in the other (0 to 1). */
export function nameScore(a, b) {
  const A = nameWords(a), B = nameWords(b);
  const shared = [...A].filter((w) => B.has(w)).length;
  return shared >= Math.min(3, A.size, B.size) && A.size && B.size ? shared / Math.min(A.size, B.size) : 0;
}
/** Do two product names describe the same item? Most of the shorter name, and stricter when the brand is unknown. */
export const sameItem = (a, b, strict) => nameScore(a, b) >= (strict ? 0.8 : 0.6);
const squashed = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Other shops selling the same item, for "More stores". You.com has no price comparison, so this searches
 * for the brand and name, and keeps other shops' products whose name matches (and brand, when it is known).
 */
export async function otherStores(token) {
  const p = unpackProduct(token);
  if (!p) throw new UpstreamError('nextPageToken is not valid.', 400);
  // On the brand's own shop (gucci.com, source "Gucci") the shop name is the brand.
  const brand = p.brand || (squashed(hostOf(p.url)).includes(squashed(p.source)) ? p.source : null);
  const text = [brand && !squashed(p.title).includes(squashed(brand)) ? brand : null, p.title].filter(Boolean).join(' ');
  const { data, cached, ms } = await shopSearch(text, p.market);
  const here = site(p.url);
  const seen = new Set([here]);
  const stores = data.products
    .filter((x) => site(x.productLink) !== here && sameItem(p.title, x.title, !brand))
    .filter((x) => !brand || [x.title, x.source, x.brand].some((t) => squashed(t).includes(squashed(brand))))
    // Closest names first, comparison sites last; one row per shop.
    .map((x, i) => [isComparison(x.productLink) ? 1 : 0, -nameScore(p.title, x.title), i, x]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).map((r) => r[3])
    .filter((x) => !seen.has(site(x.productLink)) && seen.add(site(x.productLink)))
    .map((x) => ({ name: x.source, logo: null, link: x.productLink, title: x.title, price: x.priceWithCurrency, extracted_price: x.price, original_price: x.oldPriceWithCurrency, total: null, shipping: null, rating: null, details: [x.title] }));
  return { data: { stores, text }, cached, ms };
}

/** Opens the shop's page live, for today's price, photos, sizes and stock. */
export function productPage(token) {
  const p = unpackProduct(token);
  if (!p) throw new UpstreamError('pageToken is not valid.', 400);
  return remember(['you-page-2', p.url, p.market], async () => {
    const read = (source) => request('https://ydc-index.io/v1/extract', { body: { url: p.url, extraction_source: source, timeout: 10, full_page: { extraction_formats: ['html'] } }, timeout: 13_000 });
    const data = await read('fetch').catch(() => read('cache')).catch(() => null);
    return toDetail(data?.contents?.full_page?.html, p);
  });
}

const inStock = (o) => !/OutOfStock|SoldOut|Discontinued/i.test(o?.availability || '');
export function toDetail(html, p) {
  const currency = MARKETS[p.market][1];
  const nodes = productNodes(html);
  const n = nodes.find((x) => isType(x, 'ProductGroup')) || nodes.find((x) => decode(x.name).toLowerCase() === p.title.toLowerCase()) || (nodes.length <= 3 ? nodes[0] : null) || {};
  const cost = priceOf(n, currency);
  const price = cost ? money(cost.price, currency) : p.priceWithCurrency;
  const variants = [...list(n.hasVariant), ...nodes.filter((x) => x !== n && x.size)];
  const options = (key, title) => {
    const seen = new Map();
    for (const v of variants) {
      const name = decode(typeof v[key] === 'object' ? v[key]?.name : v[key]);
      if (name) seen.set(name, seen.get(name) || offersOf(v).some(inStock) || !offersOf(v).length);
    }
    return seen.size > 1 ? [{ title, items: [...seen].slice(0, 30).map(([name, available]) => ({ name, available, selected: false, thumbnail: null, pageToken: null })) }] : [];
  };
  const images = [...new Set([p.image, ...imagesOf(n, p.url), ...variants.flatMap((v) => imagesOf(v, p.url))])].slice(0, 8);
  const offers = offersOf(n);
  const status = !cost ? 'Shop page didn’t open, so this price may be old' : offers.length && !offers.some(inStock) ? 'Out of stock' : 'In stock online';
  return {
    product: { title: decode(n.name) || p.title, brand: decode(typeof n.brand === 'object' ? n.brand?.name : n.brand) || null, description: decode(n.description).slice(0, 700) || null, images, thumbnail: images[0] },
    pricing: { minPrice: price, maxPrice: price },
    reviews: { rating: number(n.aggregateRating?.ratingValue), totalReviews: number(n.aggregateRating?.reviewCount) },
    stores: {
      totalStores: 1,
      stores: [{ name: p.source, logo: null, link: p.url, title: p.title, price, extracted_price: cost?.price ?? null, original_price: cost?.oldPrice ? money(cost.oldPrice, currency) : null, total: null, shipping: null, rating: null, details: [status] }],
      // "More stores" searches You.com for this product's name in other shops.
      storesNextPageToken: packProduct({ url: p.url, title: decode(n.name) || p.title, source: p.source, market: p.market, brand: p.brand || decode(typeof n.brand === 'object' ? n.brand?.name : n.brand) || undefined }),
    },
    variants: [...options('color', 'Colour'), ...options('size', 'Size')],
    specifications: [],
  };
}

// The tallest photos FitCheck can use: portrait, and at least this many pixels tall (Google's "large").
export const MIN_PHOTO_HEIGHT = 700;

/**
 * Image search results, checked: each photo's size is read from the start of the file, and only portrait
 * photos at least MIN_PHOTO_HEIGHT tall that load are kept (You.com, unlike Google, can't be asked for that).
 * Returns { photos, dropped: { landscape, small, blocked }, found }.
 */
export function checkedPhotoSearch(text) {
  return remember(['you-images-checked-1', text], async () => {
    const { data: found } = await photoSearch(text);
    const sizes = new Array(found.length);
    let next = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      for (let i; (i = next++) < found.length;) sizes[i] = await photoSize(found[i].originalUrl);
    }));
    const dropped = { landscape: 0, small: 0, blocked: 0 };
    const photos = found.flatMap((p, i) => {
      const size = sizes[i];
      if (!size) return dropped.blocked++, [];
      const [width, height] = size;
      if (height <= width) return dropped.landscape++, [];
      if (height < MIN_PHOTO_HEIGHT) return dropped.small++, [];
      return [{ ...p, width, height }];
    });
    return { photos, dropped, found: found.length };
  });
}

export function photoSearch(text) {
  return remember(['you-images-1', text], async () => {
    const data = await request(`https://api.you.com/v1/images?${new URLSearchParams({ q: text, count: 60 })}`);
    const seen = new Set();
    return (data.images?.results || [])
      .filter((r) => r.image_url && r.thumbnail && isOpenWeb(r.page_url) && !seen.has(r.image_url) && seen.add(r.image_url))
      .map((r, i) => ({ position: i + 1, originalUrl: r.image_url, thumbnailUrl: r.thumbnail, title: decode(r.title), pageUrl: r.page_url, sourceName: hostOf(r.page_url) }));
  });
}
