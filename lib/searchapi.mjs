// The only file that talks to searchapi.io.
import { remember, retryBlocked, UpstreamError } from './cache.mjs';

const BASE = 'https://www.searchapi.io/api/v1';
const TIMEOUT_MS = 45_000;

async function request(url) {
  const key = process.env.SEARCHAPI_KEY;
  if (!key) throw new UpstreamError('SEARCHAPI_KEY is missing. Add it to .env and restart.', 500);
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new UpstreamError(
      e.name === 'TimeoutError' ? 'SearchApi took too long to answer. Try again.' : 'Could not reach SearchApi.',
      504,
    );
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) {
    if (res.status === 401) throw new UpstreamError('SearchApi rejected the API key.', 502);
    if (res.status === 429) throw new UpstreamError('Out of SearchApi credits, or too many searches this hour.', 429);
    throw new UpstreamError(body?.error || `SearchApi returned ${res.status}.`, res.status === 400 ? 400 : 502);
  }
  return body;
}

/** Runs one search. Returns {data, cached, ms}. */
export async function search(params) {
  const clean = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').sort(),
  );
  return remember(clean, () => retryBlocked(() => request(`${BASE}/search?${new URLSearchParams(clean)}`)));
}

export async function creditsLeft() {
  const me = await request(`${BASE}/me`);
  return me.account?.remaining_credits ?? null;
}
