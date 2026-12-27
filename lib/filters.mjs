import fs from 'node:fs';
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
// Colour words shops use, in English and the demo's other languages (French, German, Hindi-English shops use English).
const COLOUR_NAMES = {
  black: 'black|noir|schwarz|nero|negro|onyx|jet|ebony',
  white: 'white|off-white|ivory|cream|ecru|snow|blanc|weiß|weiss|bianco',
  grey: 'grey|gray|charcoal|slate|ash|heather|gris|grau|grigio',
  beige: 'beige|tan|camel|stone|sand|taupe|nude|oatmeal|biscuit|khaki',
  brown: 'brown|chocolate|mocha|coffee|cognac|chestnut|espresso|marron|braun|marrone',
  red: 'red|burgundy|wine|scarlet|cherry|crimson|maroon|ruby|oxblood|rouge|rot|rosso|rojo',
  pink: 'pink|blush|rose|fuchsia|magenta|hot pink|rosa',
  orange: 'orange|rust|coral|terracotta|peach|apricot|tangerine|burnt orange',
  yellow: 'yellow|mustard|lemon|ochre|butter|jaune|gelb|giallo',
  green: 'green|olive|sage|emerald|mint|forest|lime|bottle green|vert|grün|verde',
  blue: 'blue|navy|teal|cobalt|denim|indigo|sky|azure|aqua|turquoise|bleu|blau|blu|azul',
  purple: 'purple|lilac|lavender|plum|mauve|violet|aubergine|lila|viola',
};
// Brands named with a colour ("RED Valentino", "Black Halo", "White Stuff"): their colour word isn't the product's colour.
const COLOUR_WORD = /\b(black|white|grey|gray|beige|brown|red|pink|orange|yellow|green|blue|purple|navy|ivory|olive)\b/i;
const COLOUR_BRANDS = (() => {
  try {
    const { brands } = JSON.parse(fs.readFileSync(new URL('./brands.json', import.meta.url), 'utf8'));
    return brands.filter((b) => b.includes(' ') && COLOUR_WORD.test(b)).map((b) => b.toLowerCase()).sort((a, b) => b.length - a.length);
  } catch {
    return [];
  }
})();
const withoutColourBrands = (text) => {
  let t = ` ${String(text).toLowerCase().replace(/[^\p{L}\p{N}&]+/gu, ' ')} `;
  for (const b of COLOUR_BRANDS) if (t.includes(` ${b} `)) t = t.split(` ${b} `).join(' ');
  // A fruit, flower or thing named before "print" is a pattern ("cherry print", "rose print"), not the colour.
  return t.replace(/ (cherry|cherries|rose|roses|lemon|lemons|peach|apricot|lime|mint|wine|plum|sky|sand|stone|chocolate|coffee|butter|forest|snow|ash|leopard) (print|printed|pattern|motif|embroidered|embroidery) /g, ' $2 ');
};
const colourTest = (colour) => new RegExp(`(^|[^\\p{L}])(${COLOUR_NAMES[colour]})([^\\p{L}]|$)`, 'iu');
/** Does the product say it's this colour, in its name or the shop's colour field? */
export const isColour = (p, colour) => colourTest(colour).test(withoutColourBrands(`${p.title} ${p.color || ''}`));

/**
 * Search words are only hints to every provider, so the results are checked here too. Price is strict. A brand
 * is strict when enough of it came back. Colour is strict when most results name it (then the rest are most
 * likely other colours); otherwise matches go first, because many shops, Google's especially, leave the colour
 * out of the name even when the photo shows it. Colour is applied before any sort.
 */
export function applyFilters(products, f) {
  // A price limit is in the local currency, so products priced in another country's currency can't meet it.
  const limited = f.min !== undefined || f.max !== undefined;
  let out = products.filter((p) => !(limited && p.foreign) && (f.min === undefined || p.price >= f.min) && (f.max === undefined || p.price <= f.max));
  if (f.brand) {
    const match = out.filter((p) => isBrand(p, f.brand));
    if (match.length >= 4) out = match;
  }
  if (f.color) {
    const match = out.filter((p) => isColour(p, f.color));
    // Strict when half the results name it, or when enough do to fill a page (30) out of a long list. Sources whose
    // shop pages name the colour (You.com, f.strictColour) are always strict: only products that name the colour,
    // even if that's few or none ("Nothing matches all of these filters" is shown then).
    const strict = f.strictColour || (match.length >= 4 && match.length >= Math.min(out.length / 2, 30));
    out = strict ? match : [...match, ...out.filter((p) => !isColour(p, f.color))];
  } else if (f.colorHint) {
    // A colour typed in the search ("Gucci red shirt") is a hint: matches first, nothing hidden.
    out = [...out.filter((p) => isColour(p, f.colorHint)), ...out.filter((p) => !isColour(p, f.colorHint))];
  }
  const by = { price_low: (a, b) => a.price - b.price, price_high: (a, b) => b.price - a.price, rating: (a, b) => (b.rating || 0) - (a.rating || 0) }[f.sort];
  return by ? [...out].sort(by) : out;
}
