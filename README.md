# FitCheck data demo

A small website that shows the same FitCheck screens (home feed, search, celebrity, Lens) with data from three sources. Switch between them with the dropdown at the top left:

- **SerpApi** (red): what FitCheck uses today, data from Google
- **SearchApi** (yellow): also data from Google
- **You.com** (green): products read from the shops' own websites

All three are asked the same words, in the same country.

## Run it

You need [Node.js](https://nodejs.org) 22 or newer. There is nothing else to install.

**Mac or Linux**

    cd fitcheck-demo
    ./start.sh

**Windows**

    cd fitcheck-demo
    copy .env.example .env
    npm start

Then open http://localhost:4600. Press Ctrl+C to stop.

On a Mac, if it says "permission denied", run `bash start.sh` instead.

## Add your API keys

No keys are included. The **Case studies** page (top right) works without any. For live products, open the file called `.env` in this folder and add at least one key, then start the demo again:

| Line in `.env` | Where to get a key | Free searches |
|---|---|---|
| `SERPAPI_KEY=` | https://serpapi.com/manage-api-key | 250 a month |
| `SEARCHAPI_KEY=` | https://www.searchapi.io | 100 |
| `YOUCOM_KEY=` | https://you.com/platform | $10 of credit |

Files that start with a dot are hidden. On a Mac, press Cmd + Shift + . in Finder to see them.

Keep `.env` private and don't share it. Each search uses your own credit. Results are saved for 24 hours, so repeating a search is free. Delete the `.cache` folder to start fresh.

## Good to know

- You.com can't look at photos, so when You.com is selected, **SearchApi does the photo scans** (Google Lens). The Lens page says so. That needs `SEARCHAPI_KEY`, and each scan uses one SearchApi search.
- Lens needs a public link to a photo, so photos can't be uploaded from your computer.
- With a brand filter, You.com also searches the brand's own website (for example gucci.com). The sites are listed in `lib/brand-sites.json`. This works when the site lets You.com read it: Gucci and Louis Vuitton do, Dior and Prada don't yet.
- On You.com, accessories such as bags, shoes, wallets and belts are filtered out by name and by the shop's section.
- In a feed with no brand, You.com also searches each country's main clothing shops (`lib/country-shops.json`), and a page shows up to 6 products from every shop before any shop's 7th, so it spreads across more shops. Nothing is dropped, only ordered. This costs one more You.com search per results page.
- **Search** shows what was typed: one You.com search, products closest to the typed words first, and only the filters picked. The extras below (brand's own site and country shops searched too, authenticity ranking, sale order) apply to the **feeds** only.
- In a feed with the Brand filter, results are ordered by authenticity: the brand's own site, official retailers (`lib/brand-sites.json`), other shops naming the brand, other brands, then comparison sites.
- Brands come from FitCheck's brand list (`lib/brands.json`, about 22,600 brands). Colour words inside a brand name ("RED Valentino", "Black Halo") don't count for the Colour filter.
- Each brand's own website comes from `lib/brand-sites.json` (checked by hand), then `lib/brand-sites-found.json` (found by `scripts/find-brand-sites.mjs`, which tries brandname.com and country endings and keeps only real clothing shops). To rebuild the list from a new FitCheck brand file: `node scripts/build-brands.mjs brands.json`, then `node scripts/find-brand-sites.mjs` (about 3 hours; it found 3,555 sites for 22,626 brands on 23 December 2026).
- "More stores" on a You.com product runs one search for its brand and name, and lists other shops whose item name matches, closest first.
- On sale lists discounted products first and uses SerpApi's and SearchApi's own "on sale" switch (SearchApi's is loose, so it fetches a second page when under half is discounted). New arrivals and Trending list sale items last. Nothing is removed.
- The Colour filter shows only matching products when most results name the colour; otherwise matches come first, since Google often leaves the colour out of the name even when the photo shows it.
- To measure all of this at once (sale share, colour, own-shop share, portrait photos, gender in feeds): start the demo, then `node scripts/quality-check.mjs you,searchapi,serpapi us,uk,in`.
- You.com's first search can take up to 25 seconds.
- Change `PORT` in `.env` if 4600 is already in use.

## Photo feeds (Celebrity demo)

Five tabs, each with FitCheck's own search words (from its backend), sent the same way to all three sources:

| Tab | Route | Search words |
|---|---|---|
| Celebrities | `/api/celebrity/feeds` | {male/female} celebrity red carpet fashion {country} full body (FitCheck's wording has no gender; added here) |
| Fashion week | `/api/celebrity/fashion-week-feed` | {gender} {country} fashion week runway show full body recent |
| | `/api/celebrity/fashion-week/search` | {brand} {season} {year} {location} {gender} fashion week runway show full body, empty filters skipped; or {typed words} fashion week runway show full body |
| Events | `/api/celebrity/local-events` | {country} {gender} celebrities red carpet event premiere award show full length look |
| Doppl | `/api/celebrity/images` | {name} red carpet full body image recent (also used for favourites and doppl matches) |
| Influencers | `/api/celebrity/local-influencers/feed` | {gender} INFLUENCERS {country} solo fashion full body |
| | `/api/celebrity/influencers/search` | {name} Full body solo standing fashion style images recent |

Only portrait photos are shown. Google is asked for tall, large photos; for You.com the server reads each photo's size and keeps only portrait photos at least 700 pixels tall that load. When fewer than 24 are left, one more You.com search with "full length" wording tops the feed up. When You.com finds nothing for a long wording, it tries once more without filler words such as "full body image recent".

Feeds keep to the chosen gender (Women/Men): a photo whose title clearly names the other gender (actor, tuxedo, gown, actress…) is dropped, clear matches come first and unclear ones follow. Name searches (Doppl, influencer by name) aren't filtered.

To check every feed in every country at once:

    node --env-file=.env scripts/image-check.mjs you

Use `searchapi` or `serpapi` instead of `you` to check those; that is 34 paid searches.

## What's inside

- `public/index.html`: the page
- `server.mjs`: the server
- `lib/routes.mjs`: the FitCheck routes
- `lib/serpapi.mjs`, `lib/searchapi.mjs`, `lib/youcom.mjs`: one file for each source
- `lib/mappers.mjs`, `lib/filters.mjs`, `lib/cache.mjs`: FitCheck's fields, the filters and saved results
- `lib/case-studies.json`: the case study numbers, measured on 20 December 2026
- `lib/brand-sites.json`, `lib/country-shops.json`: brands' own sites, official retailers and each country's main clothing shops
- `scripts/image-check.mjs`: photo quality for every feed and country
- `scripts/quality-check.mjs`: sale share, colour, own-shop share, portrait photos and gender, per source and country
- `test/`: run with `npm test`. Uses saved samples and no credit
