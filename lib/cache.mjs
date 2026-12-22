// Saves results on disk for CACHE_HOURS, so repeating a search is instant and free.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tests point CACHE_DIR at a folder of their own.
const cacheDir = () => process.env.CACHE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.cache');
const CACHE_MS = Number(process.env.CACHE_HOURS || 24) * 3600_000;
const inflight = new Map();

export class UpstreamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/** Google blocks a search now and then. Those aren't charged, so each provider gets one more try. */
export async function retryBlocked(load) {
  try {
    return await load();
  } catch (e) {
    if (!/could not retrieve results|couldn't get valid results/i.test(e.message)) throw e;
    return load();
  }
}

/** Returns {data, cached, ms}. `load` runs only when there is no saved result. */
export async function remember(key, load) {
  const id = crypto.createHash('sha256').update(JSON.stringify(key)).digest('hex');
  const file = path.join(cacheDir(), `${id}.json`);
  const started = Date.now();
  try {
    const hit = JSON.parse(await fs.readFile(file, 'utf8'));
    if (Date.now() - hit.at < CACHE_MS) return { data: hit.data, cached: true, ms: Date.now() - started };
  } catch {
    // Not saved yet.
  }
  if (!inflight.has(id)) {
    const job = load()
      .then(async (data) => {
        await fs.mkdir(cacheDir(), { recursive: true });
        await fs.writeFile(file, JSON.stringify({ at: Date.now(), data }));
        return data;
      })
      .finally(() => inflight.delete(id));
    inflight.set(id, job);
  }
  return { data: await inflight.get(id), cached: false, ms: Date.now() - started };
}
