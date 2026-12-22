// The filters in FitCheck's product search: type, colour, style, brand, price range and sorting.
import { UpstreamError } from './cache.mjs';

const bad = (message) => new UpstreamError(message, 400);
export const TYPES = {
  women: ['dresses', 'tops', 'blouses', 'shirts', 'cardigans', 'jackets', 'coats', 'blazers', 'trousers', 'jeans', 'skirts', 'jumpsuits', 'activewear'],
  men: ['shirts', 't-shirts', 'polo shirts', 'jumpers', 'hoodies', 'jackets', 'coats', 'blazers', 'suits', 'trousers', 'jeans', 'shorts', 'activewear'],
};
export const COLOURS = ['black', 'white', 'grey', 'beige', 'brown', 'red', 'pink', 'orange', 'yellow', 'green', 'blue', 'purple'];
export const STYLES = ['formal', 'casual', 'street', 'work', 'sporty', 'vintage', 'bohemian', 'ethnic', 'preppy', 'minimalist', 'punk'];
const SORTS = ['relevance', 'price_low', 'price_high', 'rating'];

const oneOf = (v, list, name) => {
  const s = String(v || '').trim().toLowerCase();
  if (s && !list.includes(s)) throw bad(`Unknown ${name} "${s.slice(0, 30)}".`);
  return s;
};
const money = (v, name) => {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw bad(`${name} must be a positive number.`);
  return n;
};

export function readFilters(q) {
  const f = {
    type: oneOf(q.clothingType, [...TYPES.women, ...TYPES.men], 'type'),
    color: oneOf(q.color, COLOURS, 'colour'),
    style: oneOf(q.styleType, STYLES, 'style'),
    brand: String(q.brands || '').replace(/[^\p{L}\p{N}&'. -]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40),
    min: money(q.minPrice, 'Lowest price'),
    max: money(q.maxPrice, 'Highest price'),
    sort: oneOf(q.sortBy, SORTS, 'sorting'),
  };
  if (f.min !== undefined && f.max !== undefined && f.min > f.max) throw bad('Lowest price is higher than the highest price.');
  return f;
}

/** FitCheck's word order: brand, colour, type, style. */
export const filterWords = (f) => [f.brand, f.color, f.type, f.style].filter(Boolean).join(' ');

const spaced = (t) => ` ${String(t || '').toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}&]+/gu, ' ').trim()} `;
const squash = (t) => spaced(t).replace(/[ &]/g, '');
// Whole words only, so "H&M" is not found inside "cashmere". Shop names also match when written
// together, such as "oldnavy.gap.com" for Old Navy.
export const isBrand = (p, brand) => [p.title, p.source, p.brand].some((t) => spaced(t).includes(spaced(brand))) || (squash(brand).length > 4 && squash(p.source).includes(squash(brand)));
const COLOUR_NAMES = {
  black: 'black|noir|schwarz', white: 'white|ivory|cream|blanc|weiß|weiss', grey: 'grey|gray|charcoal|gris|grau', beige: 'beige|tan|camel|stone|sand|taupe',
  brown: 'brown|chocolate|mocha|marron|braun', red: 'red|burgundy|wine|scarlet|cherry|rouge|rot', pink: 'pink|blush|rose|fuchsia|rosa', orange: 'orange|rust|coral|terracotta',
  yellow: 'yellow|mustard|lemon|jaune|gelb', green: 'green|olive|sage|khaki|emerald|vert|grün', blue: 'blue|navy|teal|cobalt|denim|bleu|blau', purple: 'purple|lilac|lavender|plum|mauve|violet|lila',
};

/**
 * Search words are only hints to every provider, so the results are checked here too. Price is
 * strict. A brand is strict when enough of it came back. Colour goes first rather than hiding
 * the rest, because many shops leave the colour out of the title.
 */
export function applyFilters(products, f) {
  // A price limit is in the local currency, so products priced in another country's currency can't meet it.
  const limited = f.min !== undefined || f.max !== undefined;
  let out = products.filter((p) => !(limited && p.foreign) && (f.min === undefined || p.price >= f.min) && (f.max === undefined || p.price <= f.max));
  if (f.brand) {
    const match = out.filter((p) => isBrand(p, f.brand));
    if (match.length >= 4) out = match;
  }
  const by = { price_low: (a, b) => a.price - b.price, price_high: (a, b) => b.price - a.price, rating: (a, b) => (b.rating || 0) - (a.rating || 0) }[f.sort];
  if (by) return [...out].sort(by);
  if (f.color) {
    const names = new RegExp(`(^|[^\\p{L}])(${COLOUR_NAMES[f.color]})([^\\p{L}]|$)`, 'iu');
    const hit = (p) => names.test(`${p.title} ${p.color || ''}`);
    out = [...out.filter(hit), ...out.filter((p) => !hit(p))];
  }
  return out;
}
