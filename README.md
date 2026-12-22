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
- You.com's first search can take up to 25 seconds.
- Change `PORT` in `.env` if 4600 is already in use.

## What's inside

- `public/index.html`: the page
- `server.mjs`: the server
- `lib/routes.mjs`: the FitCheck routes
- `lib/serpapi.mjs`, `lib/searchapi.mjs`, `lib/youcom.mjs`: one file for each source
- `lib/mappers.mjs`, `lib/filters.mjs`, `lib/cache.mjs`: FitCheck's fields, the filters and saved results
- `lib/case-studies.json`: the case study numbers, measured on 20 December 2026
- `test/`: run with `npm test`. Uses saved samples and no credit
