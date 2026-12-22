// Builds lib/brands.json from FitCheck's brand list (a JSON array of names).
//   node scripts/build-brands.mjs <fitcheck-brands.json> [word list, default /usr/share/dict/words]
// Spellings of the same brand ("10 DAYS", "10DAYS") are merged. Brands whose name is an ordinary English word
// ("JACKET", "SALE") are marked, so typing "white linen shirt" isn't read as a search for the brand WHITE.
import fs from 'node:fs';

const [input, dictPath = '/usr/share/dict/words'] = process.argv.slice(2);
if (!input) throw new Error('Usage: node scripts/build-brands.mjs <fitcheck-brands.json>');
const names = JSON.parse(fs.readFileSync(input, 'utf8'));
const dict = new Set(fs.readFileSync(dictPath, 'utf8').split('\n').map((w) => w.trim().toLowerCase()));
const key = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

const brands = new Map();
for (const raw of names) {
  const name = String(raw).replace(/\s+/g, ' ').trim();
  const k = key(name);
  // Keep the spelling with spaces ("10 DAYS" over "10DAYS"); it reads better and matches typed words.
  if (k.length >= 2 && (!brands.has(k) || name.split(' ').length > brands.get(k).split(' ').length)) brands.set(k, name);
}
const list = [...brands.values()].sort((a, b) => a.localeCompare(b));
const words = list.filter((b) => /^[A-Za-z]+$/.test(b) && dict.has(b.toLowerCase()));

fs.writeFileSync(new URL('../lib/brands.json', import.meta.url), `${JSON.stringify({
  note: "FitCheck's brand list (22 December 2026), spellings merged. 'words' are brands whose name is an ordinary English word: they count when chosen in the Brand filter, but not when typed in a search, unless lib/brand-sites.json lists them.",
  brands: list,
  words,
}, null, 0)}\n`);
console.log(`${names.length} names -> ${list.length} brands, ${words.length} of them ordinary words`);
