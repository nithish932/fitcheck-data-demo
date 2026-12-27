import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as m from '../lib/mappers.mjs';
import { retryBlocked } from '../lib/cache.mjs';
import { byGender, byTypedWords, findRoute, IMAGE_QUERIES, ownSitesFirst, saleOrder, shorterImageQuery, wording } from '../lib/routes.mjs';
import { sizeOf } from '../lib/image-size.mjs';
import * as you from '../lib/youcom.mjs';
import { shape } from '../lib/serpapi.mjs';
import { applyFilters, readFilters } from '../lib/filters.mjs';
import { server } from '../server.mjs';
process.env.CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fitcheck-test-'));
test.after(() => fs.rmSync(process.env.CACHE_DIR, { recursive: true, force: true }));
const load = (f) => JSON.parse(fs.readFileSync(new URL(`./${f}.json`, import.meta.url)));

test('feed products carry the fields the app reads', () => {
  const list = m.toProducts(load('shop').shopping_results);
  assert.ok(list.length > 10);
  for (const p of list) assert.ok(p.title && p.thumbnail && p.source && p.immersiveProductPageToken && p.price > 0 && p.priceWithCurrency);
});
test('shoes and resale shops are left out of the feed', () => {
  const row = { thumbnail: 'x', extracted_price: 1, price: '$1' };
  assert.equal(m.toProducts([{ ...row, title: 'Leather boots', seller: 'Nike' }, { ...row, title: 'Silk dress', seller: 'Poshmark' }]).length, 0);
});
test('product detail has stores, sizes and a working more-stores token', () => {
  const d = m.toDetail(load('page'));
  assert.equal(d.stores.totalStores, 3);
  assert.deepEqual(d.variants.map((v) => v.title), ['Color', 'Size']);
  assert.equal(m.unpackToken(d.stores.storesNextPageToken).page, 2);
  assert.equal(m.unpackToken('rubbish'), null);
});
test('Lens keeps priced clothes only', () => {
  const list = m.lensMatches(load('lens1').visual_matches);
  assert.ok(list.length > 0);
  for (const x of list) assert.ok(x.priceValue > 0 && !x.priceWithCurrency.includes('*'));
});
test('a photo with no prices still gives a garment to search for', () => {
  const v = load('lensA').visual_matches;
  assert.equal(m.lensMatches(v).length, 0);
  assert.match(m.garmentFromTitles(v), /gown|dress/);
  assert.equal(m.garmentFromTitles([{ title: 'Eiffel Tower' }]), null);
  assert.equal(m.garmentFromTitles(Array(3).fill({ title: 'A lace gown on the Red-Carpet' })), 'lace gown');
  assert.equal(m.garmentFromTitles([{ title: 'Sheer red gown' }, { title: 'Met Gala looks' }]), null);
});
test('celebrity photos are portrait and not from social sites', () => {
  const list = m.toCelebrityImages([...load('img').images, { original: { link: 'a', width: 1, height: 2 }, thumbnail: 'a', source: { link: 'https://www.instagram.com/p/1' } }]);
  assert.ok(list.length > 0 && list.every((i) => i.height > i.width && !i.pageUrl.includes('instagram')));
});
test('bad input is refused before a credit is spent', async () => {
  const no = (r, q) => assert.rejects(async () => findRoute(r, q)(q), (e) => e.status === 400);
  await no('GET /api/products/search', {});
  await no('GET /api/products/search', { query: 'a', minPrice: '9', maxPrice: '2' });
  await no('GET /api/products/feed/trending', { location: 'zz' });
  await no('GET /api/products/feed/trending', { page: '0' });
  await no('POST /api/lens/analyze', { imageUrl: 'file:///etc/passwd' });
  await no('GET /api/products/immersive-detail/more-stores', { nextPageToken: 'x' });
  const provider = 'you';
  await no('GET /api/products/search', { provider });
  await no('GET /api/products/search', { provider, query: 'a', minPrice: '9', maxPrice: '2' });
  await no('GET /api/products/feed/trending', { provider, location: 'zz' });
  await no('GET /api/products/immersive-detail', { provider, pageToken: Buffer.from('{"url":"file:///etc/passwd","title":"x","market":"us"}').toString('base64url') });
  await no('POST /api/lens/analyze', { provider, imageUrl: 'nonsense' });
});
const page = (...blocks) => `<meta property="og:site_name" content="Petal &amp; Pup">${blocks.map((b) => `<script type="application/ld+json">${typeof b === 'string' ? b : JSON.stringify(b)}</script>`).join('')}`;
const item = (o) => ({ '@type': 'Product', name: 'Halsey Midi Dress', url: '/products/halsey', image: '//cdn.shop.com/a.jpg', offers: { price: '1,109.50', priceCurrency: 'USD' }, ...o });

test('You.com: products are read from a shop page, broken blocks are skipped', () => {
  const list = you.toProducts(page('{broken', { '@type': 'ItemList', itemListElement: [{ item: item() }] }), 'https://shop.com/dresses', 'us');
  assert.equal(list.length, 1);
  const [p] = list;
  assert.deepEqual([p.title, p.source, p.price, p.priceWithCurrency, p.productLink, p.thumbnail], ['Halsey Midi Dress', 'Petal & Pup', 1109.5, '$1,109.50', 'https://shop.com/products/halsey', 'https://cdn.shop.com/a.jpg']);
});
test('You.com: wrong currency, no price, shoes, resale and unsafe links are left out', () => {
  const read = (o, market = 'us', url = 'https://shop.com/') => you.toProducts(page(item(o)), url, market).length;
  assert.equal(read({}), 1);
  assert.equal(read({}, 'uk'), 0);
  assert.equal(read({ offers: { price: '0.00', priceCurrency: 'USD' } }), 0);
  assert.equal(read({ name: 'Leather boots' }), 0);
  assert.equal(read({ url: 'javascript:alert(1)' }), 0);
  assert.equal(read({ url: 'https://ads.example.net/x' }), 0);
  assert.equal(read({ url: 'https://us.shop.com/x' }, 'us', 'https://www.shop.com/y'), 1);
  assert.equal(read({ url: 'https://shop.co.uk/x', offers: { price: 9, priceCurrency: 'GBP' } }, 'uk', 'https://www.shop.co.uk/y'), 1);
  assert.equal(read({}, 'us', 'https://edition.cnn.com/cnn-underscored'), 0);
  assert.equal(you.toProducts(page(item()).replace('Petal &amp; Pup', 'Poshmark'), 'https://poshmark.com/', 'us').length, 0);
});
test('You.com: prices written with a thousands dot are read correctly', () => {
  const read = (price) => you.toProducts(page(item({ offers: { price, priceCurrency: 'EUR' } })), 'https://shop.com/', 'fr')[0]?.price;
  assert.deepEqual([1.281, '1.281', '1.281,50', '1,281.50', '29,99', 29.9, 64.999, 1].map(read), [1281, 1281, 1281.5, 1281.5, 29.99, 29.9, 64999, undefined]);
});
test('You.com: shop names are written properly', () => {
  assert.equal(you.shopName('<title>Women&#39;s Jackets | The North Face</title>', 'https://www.thenorthface.com/x'), 'The North Face');
  assert.equal(you.shopName('', 'https://us.boohoo.com/x'), 'Boohoo');
});
test('You.com: accessories are left out, by name or by the shop section', () => {
  const read = (o) => you.toProducts(page(item(o)), 'https://shop.com/', 'us').length;
  assert.equal(read({ name: 'Gucci GG Small Shoulder Strap' }), 0);
  assert.equal(read({ name: 'Essence Classic card case' }), 0);
  assert.equal(read({ name: 'Re-Web', url: '/shoes/women/re-web' }), 0);
  assert.equal(read({ name: 'Jackie 1961', category: 'Handbags' }), 0);
  assert.equal(read({ name: 'Navy wool minidress', url: '/women/ready-to-wear/minidress' }), 1);
});
test('You.com: product cards are read when a shop publishes no product data', () => {
  const card = (name, price, href) => `<li><a href="${href}" aria-label="${name}, ${price}" data-price="1"><div><img alt="x" src="//media.shop.com/${href.length}.jpg"/></div></a></li>`;
  const html = `<meta property="og:site_name" content="GUCCI">${card('Printed silk shirt', '$1,980', '/us/en/pr/women/shirt-p-1')}${card('GG card case', '$350', '/us/en/pr/women/case-p-2')}${card('Wool coat', '£3,000', '/uk/coat-p-3')}`;
  const list = you.toProducts(html, 'https://www.gucci.com/us/en/ca/women', 'us');
  assert.deepEqual(list.map((p) => [p.title, p.price, p.source, p.productLink, p.thumbnail]), [['Printed silk shirt', 1980, 'GUCCI', 'https://www.gucci.com/us/en/pr/women/shirt-p-1', 'https://media.shop.com/25.jpg']]);
  assert.equal(you.toProducts(page(item()) + html, 'https://www.gucci.com/', 'us').length, 1, 'product data wins when there is some');
});
test('You.com: brand sites come from the list, or are guessed', () => {
  assert.deepEqual(you.brandSites('Gucci'), ['gucci.com']);
  assert.deepEqual(you.brandSites('Saint Laurent'), ['ysl.com']);
  assert.deepEqual(you.brandSites('Loewe'), ['loewe.com']);
  assert.deepEqual(you.brandSites('Khaité'), ['khaite.com']);
  assert.deepEqual(you.brandSites(''), []);
});
test('You.com: price-comparison sites are kept, but after real shops', async () => {
  const read = (url) => you.toProducts(page(item({ url: `${url}/item/1` })), `${url}/gucci/`, 'us').length;
  assert.equal(read('https://www.stylight.com'), 1);
  assert.equal(read('https://www.fashiola.in'), 1);
  assert.ok(you.isComparison('www.stylight.com') && you.isComparison('https://www.lyst.co.uk/x') && you.isComparison('fashiola.in'));
  assert.ok(!you.isComparison('www.farfetch.com') && !you.isComparison('myntra.com'));
});
test('the search words never ask for both men and women, or repeat a word', () => {
  assert.equal(wording({ sex: 'female', clothingType: 'shirts', color: 'red', brands: 'gucci' }, 'red gucci shirt for men'), 'gucci red shirts for men clothing');
  assert.equal(wording({ sex: 'male' }, 'linen dress for women'), 'linen dress for women clothing');
  assert.equal(wording({ sex: 'male' }, 'trending'), 'trending clothing for male');
});
test('You.com: a sale price shows the old price and the discount', () => {
  const offers = { priceCurrency: 'USD', price: 75, priceSpecification: [{ priceType: 'https://schema.org/StrikethroughPrice', price: 100 }] };
  const [p] = you.toProducts(page(item({ offers })), 'https://shop.com/', 'us');
  assert.deepEqual([p.price, p.oldPrice, p.tag], [75, 100, '25% OFF']);
});
test('You.com: product detail lists sizes with stock, and survives an unreadable page', () => {
  const p = you.unpackProduct(you.toProducts(page(item()), 'https://shop.com/', 'us')[0].immersiveProductPageToken);
  const size = (s, a) => ({ '@type': 'Product', size: s, offers: { price: 90, priceCurrency: 'USD', availability: `https://schema.org/${a}` } });
  const d = you.toDetail(page({ '@type': 'ProductGroup', name: 'Halsey Midi Dress', hasVariant: [size('S', 'InStock'), size('M', 'OutOfStock')] }), p);
  assert.deepEqual(d.variants[0].items.map((i) => [i.name, i.available]), [['S', true], ['M', false]]);
  assert.equal(d.stores.stores[0].price, '$90');
  const blank = you.toDetail(null, p);
  assert.equal(blank.stores.stores[0].price, '$1,109.50');
  assert.equal(blank.product.images.length, 1);
});
test('You.com: one shop cannot fill the page', () => {
  const g = (s, n) => Array.from({ length: n }, (_, i) => ({ id: s + i, thumbnail: s + i }));
  assert.deepEqual(you.mix([g('a', 3), g('b', 1)]).map((p) => p.id), ['a0', 'b0', 'a1', 'a2']);
});
test('both providers answer the same routes', () => {
  for (const r of ['GET /api/products/feed/trending', 'GET /api/celebrity/feeds']) assert.notEqual(findRoute(r, {}), findRoute(r, { provider: 'you' }));
  assert.equal(findRoute('GET /constructor', {}), null);
});
test('SerpApi answers come out in the same shape', () => {
  const products = m.toProducts(shape.google_shopping(load('serp-shop')).shopping_results);
  assert.ok(products.length > 10);
  for (const p of products) assert.ok(p.title && p.thumbnail && p.source && p.immersiveProductPageToken && p.price > 0);
  assert.ok(products.some((p) => p.oldPrice > p.price && p.oldPriceWithCurrency));
  const d = m.toDetail(shape.google_product_page(load('serp-imm')));
  assert.equal(d.product.brand, 'Fashion Nova');
  assert.equal(d.stores.stores[0].total, '$26.99');
  assert.ok(d.variants.every((v) => v.items.every((i) => !/^any /i.test(i.name))));
  assert.ok(m.lensMatches(shape.google_lens(load('serp-lens')).visual_matches).length > 0);
  assert.ok(m.toCelebrityImages(shape.google_images(load('serp-img')).images).length > 0);
});
test('filters: price and brand are strict, colour comes first, sorting wins', () => {
  const p = (title, price, source = 'Shop', rating = 0) => ({ title, price, source, rating });
  const list = [p('Blue dress', 50), p('Red dress', 90, 'Zara'), p('Coat', 20, 'ZARA'), p('Top', 70, 'Zara'), p('Navy dress', 30, 'Zara', 5)];
  const run = (q) => applyFilters(list, readFilters(q)).map((x) => x.title);
  assert.deepEqual(run({ minPrice: '30', maxPrice: '70' }), ['Blue dress', 'Top', 'Navy dress']);
  assert.deepEqual(run({ brands: 'zara' }), ['Red dress', 'Coat', 'Top', 'Navy dress']);
  assert.deepEqual(run({ color: 'blue' }).slice(0, 2), ['Blue dress', 'Navy dress']);
  assert.deepEqual(run({ color: 'blue', sortBy: 'price_low' }).slice(0, 2), ['Coat', 'Navy dress']);
  const named = [p('Cashmere jumper', 9), p('H&M jumper', 9), p('Coat', 9, 'H&M'), p('Top', 9, 'hm.com H&M UK'), p('Vest by H&M', 9)];
  assert.equal(applyFilters(named, readFilters({ brands: 'h&m' })).length, 4);
  assert.equal(applyFilters(Array(4).fill(p('Tee', 9, 'oldnavy.gap.com')).concat(p('Tee', 9)), readFilters({ brands: 'Old Navy' })).length, 4);
  assert.throws(() => readFilters({ color: 'nope' }), /Unknown colour/);
  assert.throws(() => readFilters({ minPrice: '-1' }), /positive/);
  assert.equal(readFilters({ brands: '<b>H&M</b>' }).brand, 'b H&M b');
});
test('every provider is asked exactly the same thing', async () => {
  const asked = [];
  const real = globalThis.fetch;
  const keys = { SERPAPI_KEY: 'k', SEARCHAPI_KEY: 'k', YOUCOM_KEY: 'k' };
  const before = Object.fromEntries(Object.keys(keys).map((k) => [k, process.env[k]]));
  Object.assign(process.env, keys);
  globalThis.fetch = async (url, o) => { asked.push({ ...Object.fromEntries(new URL(url).searchParams), ...(o?.body && JSON.parse(o.body)) }); throw new Error('offline'); };
  try {
    const q = { sex: 'female', location: 'uk', color: 'red', clothingType: 'dresses', maxPrice: '99', sortBy: 'price_low', page: '2', brands: `Nobody${process.pid}` };
    for (const provider of ['serpapi', 'searchapi', 'you']) await assert.rejects(async () => findRoute('GET /api/products/feed/on-sale', { provider })({ ...q, provider }));
  } finally {
    globalThis.fetch = real;
    for (const k in before) before[k] === undefined ? delete process.env[k] : (process.env[k] = before[k]);
  }
  const [serp, search, web] = asked;
  const text = `Nobody${process.pid} red dresses on sale clothing for female`;
  assert.deepEqual([serp.q, search.q, web.query], [text, text, text]);
  assert.deepEqual([serp.gl, serp.hl, serp.location, serp.start], ['uk', 'en', 'United Kingdom', '40']);
  assert.deepEqual([search.gl, search.hl, search.location, search.page], ['uk', 'en', 'United Kingdom', '2']);
  assert.deepEqual([web.country, web.offset], ['GB', 1]);
  for (const p of asked) assert.ok(!['price_max', 'sort_by'].some((k) => k in p), 'price and sorting are applied after the results come back');
  // On sale uses each Google source's own switch (SerpApi's is strict, SearchApi's loose); You.com has none.
  assert.deepEqual([serp.on_sale, search.on_sale, web.on_sale], ['true', 'true', undefined]);
  assert.equal(wording({ sex: 'male' }, 'trending'), 'trending clothing for male');
});
test('photo scans: You.com hands them to SearchApi, SerpApi keeps its own', async () => {
  const real = globalThis.fetch;
  const before = { ...process.env };
  Object.assign(process.env, { SERPAPI_KEY: 'k', SEARCHAPI_KEY: 'k', YOUCOM_KEY: 'k' });
  const hosts = {};
  try {
    for (const provider of ['you', 'searchapi', 'serpapi']) {
      globalThis.fetch = async (url) => { hosts[provider] = new URL(url).hostname; throw new Error('offline'); };
      const imageUrl = `https://example.com/${process.pid}-${provider}.jpg`;
      await assert.rejects(async () => findRoute('POST /api/lens/analyze', { provider })({ provider, imageUrl }));
    }
  } finally {
    globalThis.fetch = real;
    for (const n of ['SERPAPI_KEY', 'SEARCHAPI_KEY', 'YOUCOM_KEY']) before[n] === undefined ? delete process.env[n] : (process.env[n] = before[n]);
  }
  assert.deepEqual(hosts, { you: 'www.searchapi.io', searchapi: 'www.searchapi.io', serpapi: 'serpapi.com' });
});
test('photo scans: a full scan gives results on every provider', async () => {
  const real = globalThis.fetch;
  const before = { ...process.env };
  Object.assign(process.env, { SERPAPI_KEY: 'k', SEARCHAPI_KEY: 'k', YOUCOM_KEY: 'k' });
  const shop = { results: { web: [{ url: 'https://shop.com/x', contents: { html: page(...Array.from({ length: 12 }, (_, i) => item({ name: `Dress ${i}`, url: `/p/${i}`, image: `https://cdn.shop.com/${i}.jpg` }))) } }] } };
  const answers = { 'www.searchapi.io': { google_lens: load('lens1'), google_shopping: load('shop') }, 'serpapi.com': { google_lens: load('serp-lens'), google_shopping: load('serp-shop') } };
  let lens = null;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const engine = u.searchParams.get('engine');
    return Response.json(engine === 'google_lens' && lens ? lens : answers[u.hostname]?.[engine] || shop);
  };
  try {
    for (const [provider, by] of [['you', 'SearchApi'], ['searchapi', 'SearchApi'], ['serpapi', 'SerpApi']]) {
      const scan = async (name) => (await findRoute('POST /api/lens/analyze', { provider })({ provider, imageUrl: `https://example.com/${process.pid}-${name}-${provider}.jpg` })).body;
      lens = null;
      const good = await scan('good');
      assert.equal(good.scannedBy, by);
      assert.ok(good.matches.length > 0 && good.matches[0].priceWithCurrency);
      // Nobody sells it: similar clothes come from the chosen source.
      lens = { visual_matches: Array(5).fill({ title: 'A lace gown at the gala', source: 'News', link: 'https://news.com' }) };
      const none = await scan('none');
      assert.equal(none.similarQuery, 'lace gown');
      assert.ok(none.similar.length > 0, provider);
      assert.equal(none.similar[0].source === 'Petal & Pup', provider === 'you');
    }
  } finally {
    globalThis.fetch = real;
    for (const n of ['SERPAPI_KEY', 'SEARCHAPI_KEY', 'YOUCOM_KEY']) before[n] === undefined ? delete process.env[n] : (process.env[n] = before[n]);
  }
});
test('a blocked search is tried once more, other errors are not', async () => {
  let n = 0;
  const blocked = () => { n++; return n === 1 ? Promise.reject(new Error('We could not retrieve results for this search.')) : Promise.resolve('ok'); };
  assert.equal(await retryBlocked(blocked), 'ok');
  n = 0;
  await assert.rejects(retryBlocked(() => { n++; return Promise.reject(new Error('Out of credits')); }));
  assert.equal(n, 1);
});
test('case studies: every number on the page adds up', async () => {
  const { body: d } = await findRoute('GET /api/demo/case-studies', {})({});
  assert.equal(d.cases.length, 5);
  for (const c of d.cases) for (const p of ['serpapi', 'searchapi', 'you']) {
    const x = c.results[p];
    assert.equal(x.shops.reduce((n, [, k]) => n + k, 0), x.items);
    assert.ok(x.own <= x.items && x.examples.length === Math.min(3, x.items), `${c.brand} ${p}`);
    assert.ok(x.examples.every((e) => e.title && e.price && /^https:/.test(e.photo) && /^https?:/.test(e.link)));
  }
});
test('other sites and hosts cannot use the server', async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const { request } = await import('node:http');
  const status = (path, headers) => new Promise((ok) => request({ port, path, headers }, (r) => { r.resume(); ok(r.statusCode); }).end());
  assert.equal(await status('/', { host: 'evil.com' }), 403);
  assert.equal(await status('/api/lens/scans', { host: 'localhost', 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await status('/api/lens/scans', { host: 'localhost' }), 200);
  assert.equal(await status('/.env', { host: 'localhost' }), 404);
  server.close();
});

test('You.com: the brand site is a priority, other shops still show', () => {
  const items = (n, shop) => Array.from({ length: n }, (_, i) => ({ id: `${shop}-${i}`, source: shop }));
  const list = ownSitesFirst(items(50, 'gucci.com'), [...items(20, 'farfetch'), { id: 'gucci.com-0', source: 'farfetch' }], 60);
  assert.deepEqual(list.slice(0, 30).map((p) => p.source), Array(30).fill('gucci.com'), 'brand site first');
  assert.deepEqual(list.slice(30, 50).map((p) => p.source), Array(20).fill('farfetch'), 'other shops inside the first page');
  assert.equal(list.length, 70, 'nothing dropped but the repeat');
  assert.deepEqual(ownSitesFirst([], items(3, 'myntra')).map((p) => p.id), ['myntra-0', 'myntra-1', 'myntra-2']);
});

test('You.com: plain product cards are read, banners and ad trackers are skipped', () => {
  const card = (slug, name, price, was = '') => `<div class="card"><a href="/products/${slug}"><img src="//shop.in/cdn/${slug}.jpg" alt="${name}"></a>
    <a href="/products/${slug}?variant=2"><span>${name}</span><span class=money>₹ ${price}</span>${was && `<s>₹ ${was}</s>`}</a></div>`;
  const html = `<title>Shop</title><script>var money_format="₹ {{amount}}";</script>
    <a href="/products/linen-shirt"><img src="//shop.in/cdn/banner.jpg" alt="Sale banner"></a>
    <a href="/products/x-dress"><img src="https://sponsored-ads.shop.in/imp?x=1" width="1" height="1"></a>
    ${card('linen-shirt', 'Pure Linen Shirt', '1,280', '2,499')}${card('x-dress', 'Floral Maxi Dress', '999')}${card('denim-jeans', 'High Rise Denim Jeans', '1,499')}
    ${card('leather-belt', 'Leather Belt', '799')}<a href="/collections/tops">Tops ₹ 499</a>`;
  const list = you.toProducts(html, 'https://shop.in/collections/women', 'in');
  assert.deepEqual(list.map((p) => [p.title, p.price, p.oldPrice, p.productLink, p.thumbnail]), [
    ['Pure Linen Shirt', 1280, 2499, 'https://shop.in/products/linen-shirt', 'https://shop.in/cdn/linen-shirt.jpg'],
    ['Floral Maxi Dress', 999, null, 'https://shop.in/products/x-dress', 'https://shop.in/cdn/x-dress.jpg'],
    ['High Rise Denim Jeans', 1499, null, 'https://shop.in/products/denim-jeans', 'https://shop.in/cdn/denim-jeans.jpg'],
  ]);
  assert.equal(you.toProducts(html.replace(/₹/g, '$'), 'https://shop.in/collections/women', 'in').length, 0, 'prices in another currency are not read');
});

test('You.com: a search lists real shops first and comparison sites last', async () => {
  const real = globalThis.fetch;
  const before = process.env.YOUCOM_KEY;
  process.env.YOUCOM_KEY = 'k';
  const shopPage = (host, n) => ({ url: `https://www.${host}/women`, contents: { html: page(...Array.from({ length: n }, (_, i) => item({ name: `${host} dress ${i}`, url: `https://www.${host}/item/${i}`, image: `https://cdn.${host}/${i}.jpg` }))) } });
  globalThis.fetch = async () => Response.json({ results: { web: [shopPage('stylight.com', 5), shopPage('myntra.com', 5), shopPage('fashiola.in', 5), shopPage('ajio.com', 5), shopPage('nykaa.com', 5)] } });
  try {
    const { data } = await you.shopSearch(`ordering test ${process.pid}`, 'us');
    const sites = data.products.map((p) => new URL(p.productLink).hostname.split('.')[1]);
    assert.equal(sites.length, 25, 'nothing is dropped');
    assert.deepEqual([...new Set(sites.slice(0, 15))].sort(), ['ajio', 'myntra', 'nykaa']);
    assert.deepEqual([...new Set(sites.slice(15))].sort(), ['fashiola', 'stylight']);
  } finally {
    globalThis.fetch = real;
    before === undefined ? delete process.env.YOUCOM_KEY : (process.env.YOUCOM_KEY = before);
  }
});

test('You.com: a brand typed in the search is found, longest name first', () => {
  assert.equal(you.brandIn('gucci shirts'), 'gucci');
  assert.equal(you.brandIn('red Saint Laurent blazer'), 'saint laurent');
  assert.equal(you.brandIn('summer dresses'), null);
  assert.equal(you.brandIn(undefined), null);
});

test('You.com: the country a shop page sells to comes from its address', () => {
  const cases = {
    'https://www.bonprix.de/kategorie/damen': 'de', 'https://www.next.co.uk/women': 'uk', 'https://www.gucci.com/uk/en_gb/ca/men': 'uk',
    'https://www.gucci.com/us/en/ca/men': 'us', 'https://shop.mango.com/gb/en/women': 'uk', 'https://www.gucci.com/cz/en_gb/ca/men': null,
    'https://us.shein.com/trends': 'us', 'https://www.amazon.com/s?k=dress': 'us', 'https://www.zara.com/en-ae/woman': 'ae', 'https://www.amazon.in/x': 'in',
  };
  for (const [url, market] of Object.entries(cases)) assert.equal(you.pageMarket(url), market, url);
});

test('You.com: products in another currency are kept after local ones, and a price limit skips them', async () => {
  const real = globalThis.fetch;
  const before = process.env.YOUCOM_KEY;
  process.env.YOUCOM_KEY = 'k';
  const shopPage = (url, currency, n) => ({ url, contents: { html: page(...Array.from({ length: n }, (_, i) => item({ name: `Silk dress ${i}`, url: `${url}/item/${i}`, image: `${url}/${i}.jpg`, offers: { price: '199', priceCurrency: currency } }))) } });
  globalThis.fetch = async () => Response.json({ results: { web: [shopPage('https://www.gucci.com/us/en', 'USD', 3), shopPage('https://www.namshi.ae/women', 'AED', 3)] } });
  try {
    const { data } = await you.shopSearch(`currency test ${process.pid}`, 'ae');
    assert.deepEqual(data.products.map((p) => [new URL(p.productLink).hostname.split('.')[1], !!p.foreign, p.priceWithCurrency.slice(0, 3)]).map((x) => x.join(' ')),
      ['namshi false AED', 'namshi false AED', 'namshi false AED', 'gucci true USD', 'gucci true USD', 'gucci true USD']);
    const { applyFilters } = await import('../lib/filters.mjs');
    assert.equal(applyFilters(data.products, { max: 100000 }).length, 3);
  } finally {
    globalThis.fetch = real;
    before === undefined ? delete process.env.YOUCOM_KEY : (process.env.YOUCOM_KEY = before);
  }
});

test('You.com: feeds rank a brand by authenticity; a search keeps You.com\'s order', async () => {
  const real = globalThis.fetch;
  const before = process.env.YOUCOM_KEY;
  process.env.YOUCOM_KEY = 'k';
  const shop = (url, name, currency = 'USD') => ({ url, contents: { html: page(...[0, 1, 2].map((i) => item({ name: `${name} ${i}`, url: `${url}/item/${i}`, image: `${url}/${i}.jpg`, offers: { price: '500', priceCurrency: currency } }))) } });
  const web = [shop('https://www.sharkshirts.in/men', 'Gucci Red T-Shirt', 'INR'), shop('https://www.veromoda.in/men', 'Dark Red Graphic Shirt', 'INR'),
    shop('https://www.fashiola.in/gucci', 'Gucci red silk shirt', 'INR'), shop('https://www.net-a-porter.com/en-us/gucci', 'Gucci logo shirt'), shop('https://www.gucci.com/us/en/ca/men', 'Gucci silk shirt')];
  globalThis.fetch = async () => Response.json({ results: { web } });
  try {
    // A feed with the Brand filter ranks by authenticity.
    const q = { provider: 'you', sex: 'male', location: 'in', brands: 'Gucci' };
    const { body } = await findRoute('GET /api/products/feed/trending', q)(q);
    const order = [...new Set(body.products.map((p) => new URL(p.productLink).hostname.replace('www.', '')))];
    assert.deepEqual(order.slice(0, 2), ['gucci.com', 'net-a-porter.com'], 'brand site, then official retailers');
    assert.ok(order.indexOf('fashiola.in') === order.length - 1, 'comparison sites last');
    // A search shows what was typed, in You.com's order: no ranking, nothing extra searched.
    const s = { provider: 'you', sex: 'male', location: 'in', query: `Gucci red shirt ${process.pid}` };
    const found = (await findRoute('GET /api/products/search', s)(s)).body.products;
    assert.equal(new URL(found[0].productLink).hostname, 'www.sharkshirts.in', 'search keeps the order the shops came back in');
  } finally {
    globalThis.fetch = real;
    before === undefined ? delete process.env.YOUCOM_KEY : (process.env.YOUCOM_KEY = before);
  }
});

test("image queries match FitCheck's backend word for word (Shehzad's examples)", () => {
  const Q = IMAGE_QUERIES;
  assert.equal(Q.fashionWeekFeed({ sex: 'female', location: 'in' }), 'women India fashion week runway show full body recent');
  assert.equal(Q.fashionWeekSearch({ sex: 'female', location: 'in', brand: 'Gucci', season: 'Spring', year: '2026', city: 'Milan' }), 'Gucci Spring 2026 Milan women fashion week runway show full body');
  assert.equal(Q.fashionWeekSearch({ sex: 'male', location: 'us', brand: 'Prada' }), 'Prada men fashion week runway show full body', 'empty filters are skipped');
  assert.equal(Q.fashionWeekSearch({ sex: 'male', location: 'us', brand: 'Prada', q: 'met gala' }), 'met gala fashion week runway show full body', 'free text');
  assert.equal(Q.events({ sex: 'female', location: 'in' }), 'India women celebrities red carpet event premiere award show full length look');
  assert.equal(Q.doppl({ name: 'Zendaya' }), 'Zendaya red carpet full body image recent');
  assert.equal(Q.influencersFeed({ sex: 'female', location: 'in' }), 'women INFLUENCERS India solo fashion full body');
  assert.equal(Q.influencerSearch({ name: 'Komal Pandey' }), 'Komal Pandey Full body solo standing fashion style images recent');
  assert.equal(Q.celebrities({ location: 'ae', sex: 'male' }), 'male celebrity red carpet fashion United Arab Emirates full body', 'FitCheck wording plus the gender');
  assert.throws(() => Q.fashionWeekSearch({ location: 'us', year: '26' }), /Year/);
  assert.equal(shorterImageQuery('Zendaya red carpet full body image recent'), 'Zendaya red carpet');
});

test('You.com: "More stores" matches the same item by name', () => {
  assert.ok(you.sameItem('Web-trim polo shirt', 'Gucci Web-trim Polo Shirt'));
  assert.ok(you.sameItem('Embroidered cotton piqué polo shirt', 'Cotton pique polo shirt with embroidery'));
  assert.ok(!you.sameItem('Web-trim polo shirt', 'Linen summer dress'));
  assert.ok(!you.sameItem('Cotton polo shirt', 'Wool cardigan with pockets', true));
  assert.ok(you.nameScore('Web-trim polo shirt', 'Gucci Web-trim Polo Shirt') > you.nameScore('Web-trim polo shirt', 'Gucci Web-Stripe Wool Polo Shirt'));
});

test('You.com: a results page spreads across shops first, and nothing is dropped', () => {
  const items = (shop, n, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `${shop}-${i}`, thumbnail: `${shop}-${i}.jpg`, productLink: `https://www.${shop}.com/p/${i}`, ...extra }));
  const list = you.blend([...items('zalando', 16), ...items('otto', 16), ...items('stylight', 4)], [...items('bonprix', 16), ...items('gucci', 4, { foreign: true })]);
  const shop = (p) => new URL(p.productLink).hostname.split('.')[1];
  assert.equal(list.length, 56, 'nothing dropped');
  assert.deepEqual([...new Set(list.slice(0, 22).map(shop))], ['zalando', 'otto', 'bonprix', 'gucci'], 'first round: up to 6 per real shop, local before other countries');
  assert.deepEqual([...new Set(list.slice(-4).map(shop))], ['stylight'], 'comparison sites last');
});

test("You.com: brands from FitCheck's list are recognised in a search, everyday clothing words are not", () => {
  assert.equal(you.brandIn('biba kurta'), 'biba');
  assert.equal(you.brandIn('levis jeans'), "levi's");
  assert.equal(you.brandIn('red Saint Laurent blazer'), 'saint laurent');
  assert.equal(you.brandIn('free people maxi dress'), 'free people');
  assert.equal(you.brandIn('justfab boots'), 'just fab', 'typed without the space');
  assert.deepEqual(you.brandSites('biba'), ['biba.in']);
  for (const t of ['linen shirt', 'little black dress', 'white linen shirt for men', 'denim jacket', 'summer maxi dress']) assert.equal(you.brandIn(t), null, t);
});

test('sale items: first in On sale, last in New arrivals and Trending, and never removed', () => {
  const list = [{ id: 'a', price: 50, oldPrice: 80 }, { id: 'b', price: 40 }, { id: 'c', price: 30, oldPrice: 60 }, { id: 'd', price: 20, oldPrice: null }];
  const ids = (l) => l.map((p) => p.id).join('');
  assert.equal(ids(saleOrder(list, 'on-sale')), 'acbd');
  assert.equal(ids(saleOrder(list, 'new-arrivals')), 'bdac');
  assert.equal(ids(saleOrder(list, 'trending')), 'bdac');
  assert.equal(ids(saleOrder(list, undefined)), 'abcd', 'search keeps its order');
});

test('photo feeds keep the chosen gender: the other gender is dropped, clear matches first, unclear ones after', () => {
  const photos = [{ title: 'Ranveer Singh, actor, in a black tuxedo' }, { title: 'Red carpet look of the night' }, { title: 'Deepika Padukone in a sequin gown' }, { title: 'Actress and actor arrive together' }];
  const women = byGender(photos, { sex: 'female' }, 'events');
  assert.deepEqual(women.list.map((p) => p.title), ['Deepika Padukone in a sequin gown', 'Actress and actor arrive together', 'Red carpet look of the night']);
  assert.equal(women.other, 1);
  assert.deepEqual(byGender(photos, { sex: 'male' }, 'celebrities').list.map((p) => p.title)[0], 'Ranveer Singh, actor, in a black tuxedo');
  assert.equal(byGender(photos, { sex: 'female' }, 'doppl').list.length, 4, 'name searches are not filtered');
});

test('photo sizes are read from the first bytes of a PNG or JPEG', () => {
  const png = Buffer.alloc(33); png.set([0x89, 0x50, 0x4e, 0x47]); png.writeUInt32BE(800, 16); png.writeUInt32BE(1200, 20);
  assert.deepEqual(sizeOf(png), [800, 1200]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0xb0, 0x03, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(sizeOf(jpg), [800, 1200]);
});

test('colour filter: strict when most results name the colour, matches first otherwise, and applied before sorting', async () => {
  const { applyFilters } = await import('../lib/filters.mjs');
  const p = (id, title, price = 10) => ({ id, title, price });
  const mostly = [p('a', 'Navy linen shirt', 30), p('b', 'Sky blue shirt', 10), p('c', 'Cobalt shirt', 20), p('d', 'Blue oxford', 40), p('e', 'White shirt', 5)];
  assert.deepEqual(applyFilters(mostly, { color: 'blue' }).map((x) => x.id), ['a', 'b', 'c', 'd'], 'most say blue: the white one is dropped');
  assert.deepEqual(applyFilters(mostly, { color: 'blue', sort: 'price_low' }).map((x) => x.id), ['b', 'c', 'a', 'd'], 'colour still applies with a sort');
  const few = [p('a', 'Shirt'), p('b', 'Blue shirt'), p('c', 'Tee'), p('d', 'Polo'), p('e', 'Top')];
  assert.deepEqual(applyFilters(few, { color: 'blue' }).map((x) => x.id), ['b', 'a', 'c', 'd', 'e'], 'few say it (Google often omits colour): matches first, nothing dropped');
  assert.deepEqual(applyFilters(mostly, { colorHint: 'blue' }).map((x) => x.id), ['a', 'b', 'c', 'd', 'e'], 'a typed colour only ranks');
});

test('a review count next to a rupee price is not read as the price; euros after the number still are', () => {
  const card = (slug, name, priceHtml) => `<div><a href="/products/${slug}"><img src="//shop.in/${slug}.jpg" alt="${name}"></a><a href="/products/${slug}?v=1">${name}</a><span>4.2 (46,407)</span> ${priceHtml}</div>`;
  const inr = `<title>Shop</title>${card('hoodie', 'Zip Hooded Sweatshirt', '<span>₹728</span>')}${card('tee', 'Cotton Crew Tee', '<span>₹449</span>')}${card('dress', 'Linen Midi Dress', '<span>₹1,299</span>')}`;
  assert.deepEqual(you.toProducts(inr, 'https://shop.in/c/women', 'in').map((p) => p.price), [728, 449, 1299]);
  const eur = inr.replace(/₹(\d[\d,]*)/g, (_, n) => `${n},00 €`).replace(/shop\.in/g, 'shop.de');
  assert.deepEqual(you.toProducts(eur, 'https://shop.de/c/damen', 'de').map((p) => p.price), [728, 449, 1299]);
});

test('search: products closest to the typed words come first, nothing removed', () => {
  const list = [{ id: 'a', title: 'Ribbed v-neck top and shorts set' }, { id: 'b', title: 'Valentino Short Georgette Dress' }, { id: 'c', title: 'Star lace maxi dresses' }, { id: 'd', title: 'Red Valentino cherry-print dress' }];
  assert.deepEqual(byTypedWords(list, 'red valentino dress').map((p) => p.id), ['d', 'b', 'c', 'a']);
  assert.deepEqual(byTypedWords(list, '').map((p) => p.id), ['a', 'b', 'c', 'd']);
});

test('colour filter on You.com shows only products that name the colour', async () => {
  const { applyFilters } = await import('../lib/filters.mjs');
  const p = (id, title) => ({ id, title, price: 10 });
  const list = [p('a', 'Red mini dress'), p('b', 'Black dress'), p('c', 'Red midi'), p('d', 'Grey dress'), p('e', 'Red top'), p('f', 'White dress'), p('g', 'Red skirt'), p('h', 'Blue dress'), p('i', 'Navy dress'), p('j', 'Green dress')];
  assert.deepEqual(applyFilters(list, { color: 'red', strictColour: true }).map((x) => x.id), ['a', 'c', 'e', 'g']);
  assert.equal(applyFilters(list, { color: 'red' }).length, 10, 'Google (names often omit colour): matches first, rest kept');
  assert.deepEqual(applyFilters(list.slice(0, 2), { color: 'red', strictColour: true }).map((x) => x.id), ['a'], 'even when few match');
});
