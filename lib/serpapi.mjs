// The only file that talks to SerpApi. It sends the same calls FitCheck's backend sends today,
// then hands the answers back in SearchApi's shape so both share one set of mappers.
import { remember, retryBlocked, UpstreamError } from './cache.mjs';

const BASE = 'https://serpapi.com';

async function request(path, params = {}) {
  const key = process.env.SERPAPI_KEY;
  if (!key) throw new UpstreamError('SERPAPI_KEY is missing. Add it to .env and restart.', 500);
  let res;
  try {
    res = await fetch(`${BASE}/${path}?${new URLSearchParams({ ...params, api_key: key })}`, { signal: AbortSignal.timeout(45_000) });
  } catch (e) {
    throw new UpstreamError(e.name === 'TimeoutError' ? 'SerpApi took too long to answer. Try again.' : 'Could not reach SerpApi.', 504);
  }
  const body = await res.json().catch(() => null);
  if (res.status === 401) throw new UpstreamError('SerpApi rejected the API key.', 502);
  if (res.status === 429) throw new UpstreamError('Out of SerpApi searches, or too many this hour.', 429);
  // "No results" arrives as an error message on a normal answer.
  if (body?.error && /hasn't returned any results/i.test(body.error)) return body;
  if (!res.ok || !body || body.error) throw new UpstreamError(String(body?.error || `SerpApi returned ${res.status}.`).replaceAll(key, ''), res.status === 400 ? 400 : 502);
  return body;
}

const ask = {
  google_shopping: (p) => ({
    engine: 'google_shopping', q: p.q, gl: p.gl, hl: p.hl, location: p.location, device: 'desktop', num: 100, on_sale: p.on_sale,
    ...(p.page > 1 && { start: (p.page - 1) * 40 }),
  }),
  google_product_page: (p) => ({ engine: 'google_immersive_product', page_token: p.product_token }),
  google_product_offers: (p) => ({ engine: 'google_immersive_product', page_token: p.product_token }),
  google_images: (p) => ({ engine: 'google_images', q: p.q, gl: p.gl, hl: p.hl, location: p.location, google_domain: 'google.com', device: 'desktop', imgar: 't', imgsz: 'l' }),
  google_lens: (p) => ({ engine: 'google_lens', url: p.url, country: p.country, hl: 'en', type: 'all', q: p.q }),
};

const toOffer = (s) => ({
  title: s.title, link: s.link, price: s.price, extracted_price: s.extracted_price, original_price: s.original_price,
  total_price: s.total, rating: s.rating, details: s.details_and_offers, merchant: { name: s.name, favicon: s.logo },
});
const tokenIn = (link) => {
  try {
    return new URL(link).searchParams.get('page_token');
  } catch {
    return null;
  }
};

export const shape = {
  google_shopping: (d) => ({
    shopping_results: (d.shopping_results || []).map((p) => ({
      ...p, seller: p.source, favicon: p.source_icon, product_token: p.immersive_product_page_token,
      original_price: p.old_price, extracted_original_price: p.extracted_old_price,
    })),
  }),
  google_product_page: (d) => {
    const p = d.product_results;
    if (!p) return {};
    return {
      product: {
        title: p.title, images: p.thumbnails, rating: p.rating, reviews: p.reviews, description: p.about_the_product?.description,
        product_token: p.stores_next_page_token,
        variations: (p.variants || []).map((v) => ({
          title: v.title,
          options: (v.items || []).filter((i) => !/^any /i.test(i.name)).map((i) => ({ title: i.name, is_available: i.available, is_current_product: i.selected, image: i.thumbnail, product_token: tokenIn(i.serpapi_link) })),
        })),
      },
      offers: (p.stores || []).map(toOffer),
      specifications: p.brand ? [{ name: 'Brand', value: p.brand }] : [],
    };
  },
  google_product_offers: (d) => ({ offers: (d.product_results?.stores || []).map(toOffer), next_token: d.product_results?.stores_next_page_token || null }),
  google_images: (d) => ({
    images: (d.images_results || []).map((i) => ({
      position: i.position, title: i.title, thumbnail: i.thumbnail, source: { name: i.source, link: i.link },
      original: { link: i.original, width: i.original_width, height: i.original_height },
    })),
  }),
  google_lens: (d) => ({
    visual_matches: (d.visual_matches || []).map((m) => ({
      title: m.title, link: m.link, source: m.source, thumbnail: m.thumbnail, image: { link: m.image },
      price: m.price?.value, extracted_price: m.price?.extracted_value, currency: m.price?.currency,
    })),
  }),
};

/** Takes the same input as searchapi.mjs `search`, and answers in the same shape. */
export function search(input) {
  const params = ask[input.engine](input);
  return remember(['serpapi-1', params], async () => shape[input.engine](await retryBlocked(() => request('search.json', params))));
}

export const searchesLeft = async () => (await request('account.json')).total_searches_left ?? null;
