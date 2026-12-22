// Turns SearchApi results into the shapes FitCheck's app already reads
// (product feed, immersive product detail, Lens matches, celebrity images).
import fs from 'node:fs';

const kw = JSON.parse(fs.readFileSync(new URL('./fitcheck-keywords.json', import.meta.url), 'utf8'));
const words = (t) => String(t || '').toLowerCase().split(/\W+/);
const has = (list, t) => list.some((k) => String(t || '').toLowerCase().includes(k));

/** FitCheck's feed rule: keep a title with a clothing word, or one with no non-clothing word. */
export const isClothing = (title) => has(kw.clothing, title) || !has(kw.nonClothing, title);
/** FitCheck's Lens rule: a whole clothing word must appear. */
export const isClothingStrict = (title) => kw.clothing.some((k) => words(title).includes(k));
export const isResale = (store) => has(kw.resaleStores, store);

export function toProduct(p) {
  return {
    id: p.product_id || `item_${p.position}`,
    type: 'search',
    position: p.position ?? null,
    productId: p.product_id || null,
    title: p.title,
    productLink: p.product_link || null,
    immersiveProductPageToken: p.product_token || null,
    source: p.seller,
    sourceIcon: p.favicon || null,
    priceWithCurrency: p.price,
    price: p.extracted_price,
    oldPrice: p.extracted_original_price ?? null,
    oldPriceWithCurrency: p.original_price ?? null,
    rating: p.rating ?? null,
    reviews: p.reviews ?? null,
    thumbnail: p.thumbnail,
    images: [p.thumbnail].filter(Boolean),
    tag: p.tag || null,
    delivery: p.delivery || null,
    extensions: [p.delivery, p.delivery_return].filter(Boolean),
  };
}

export const toProducts = (rows = []) =>
  rows
    .filter((p) => p.title && p.thumbnail && p.extracted_price != null)
    .filter((p) => isClothing(p.title) && !isResale(p.seller))
    .map(toProduct);

// The token FitCheck passes back for "more stores": the product plus the next page number.
export const packToken = (t, page) => Buffer.from(JSON.stringify({ t, page })).toString('base64url');
export function unpackToken(s) {
  try {
    const { t, page } = JSON.parse(Buffer.from(String(s), 'base64url').toString());
    if (typeof t === 'string' && Number.isInteger(page) && page > 0) return { t, page };
  } catch {
    // Falls through to null.
  }
  return null;
}

export const toStore = (o) => ({
  name: o.merchant?.name || 'Store',
  logo: o.merchant?.favicon || null,
  link: o.link || null,
  title: o.title,
  price: o.price,
  extracted_price: o.extracted_price,
  original_price: o.original_price || null,
  total: o.total_price || null,
  shipping: o.delivery_price || null,
  rating: o.rating ?? null,
  details: (o.details || []).slice(0, 3),
});

export function toDetail(data) {
  const p = data.product || {};
  const stores = (data.offers || []).map(toStore);
  const prices = (data.offers || []).filter((o) => o.extracted_price != null).sort((a, b) => a.extracted_price - b.extracted_price);
  const spec = (n) => (data.specifications || []).find((s) => s.name === n)?.value;
  return {
    product: {
      title: p.title,
      brand: spec('Brand') || null,
      description: p.description || null,
      images: p.images || [],
      thumbnail: p.images?.[0] || null,
    },
    pricing: { minPrice: prices[0]?.price || null, maxPrice: prices.at(-1)?.price || null },
    reviews: { rating: p.rating ?? null, totalReviews: p.reviews ?? null },
    stores: {
      totalStores: stores.length,
      stores,
      storesNextPageToken: stores.length >= 3 && p.product_token ? packToken(p.product_token, 2) : null,
    },
    variants: (p.variations || []).map((v) => ({
      title: v.title,
      items: (v.options || []).map((o) => ({
        name: o.title,
        available: o.is_available !== false,
        selected: !!o.is_current_product,
        thumbnail: o.image || null,
        pageToken: o.product_token || null,
      })),
    })),
    specifications: data.specifications || [],
  };
}

export const toLensMatch = (m) => ({
  title: m.title,
  link: m.link,
  source: m.source,
  priceCurrency: m.currency || null,
  priceValue: m.extracted_price,
  priceWithCurrency: String(m.price || '').replace('*', ''),
  thumbnail: m.thumbnail || m.image?.link,
});

/** FitCheck's Lens filter: clothing only, no resale shops, must have a price. */
export const lensMatches = (rows = []) =>
  rows
    .filter((m) => isClothingStrict(m.title) && !isResale(m.source) && m.extracted_price != null)
    .map(toLensMatch);

const GARMENTS = 'gown dress suit tuxedo blazer jacket coat trench cardigan sweater jumper hoodie sweatshirt shirt blouse top tee corset skirt trousers pants jeans shorts jumpsuit romper vest'.split(' ');
const DESCRIBERS = 'black white red blue green pink yellow orange purple brown beige cream gold silver grey gray navy burgundy ivory emerald corset lace satin silk velvet leather denim linen sequin sheer mesh feather tulle chiffon knit tweed floral striped strapless backless draped ruched pleated ruffled halter maxi midi mini wrap bodycon oversized tailored cropped embellished beaded metallic'.split(' ');

// One stray title is often about somebody else's outfit, so a word needs this many to count.
const MIN_TITLES = 3;

/**
 * When Lens finds the photo but nobody selling it (news and red-carpet pictures), read the
 * garment out of the page titles, e.g. "corset gown", so Shopping can look for similar ones.
 */
export function garmentFromTitles(rows = []) {
  const count = (list) => {
    const n = new Map();
    for (const r of rows.slice(0, 30)) for (const w of new Set(words(String(r.title).replace(/(red|blue|green|pink|black|white)[ -]carpet/gi, ' ')))) if (list.includes(w)) n.set(w, (n.get(w) || 0) + 1);
    return [...n].filter(([, c]) => c >= MIN_TITLES).sort((a, b) => b[1] - a[1]).map(([w]) => w);
  };
  const garment = count(GARMENTS).find((g) => g !== 'corset') || count(GARMENTS)[0];
  if (!garment) return null;
  return [...count(DESCRIBERS).filter((d) => d !== garment).slice(0, 2), garment].join(' ');
}

const BLOCKED_HOSTS = [...kw.socialHosts, ...kw.watermarkHosts];
export const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
/** FitCheck leaves out social networks, Pinterest and stock-photo sites. */
export const isOpenWeb = (link) => {
  const h = hostOf(link);
  return !!h && !h.startsWith('pinterest.') && !h.includes('.pinterest.') && !BLOCKED_HOSTS.some((b) => h === b || h.endsWith(`.${b}`));
};
export const toCelebrityImages = (rows = []) =>
  rows
    .filter((r) => r.original?.link && r.thumbnail)
    .filter((r) => isOpenWeb(r.source?.link))
    .filter((r) => r.original.height > r.original.width)
    .map((r) => ({
      position: r.position,
      originalUrl: r.original.link,
      thumbnailUrl: r.thumbnail,
      width: r.original.width,
      height: r.original.height,
      title: r.title,
      pageUrl: r.source?.link,
      sourceName: r.source?.name,
    }));
