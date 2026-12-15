// Tiny CoinGecko Pro API client. Server-side only: the key never reaches the browser.
const BASE = "https://pro-api.coingecko.com/api/v3";
const cache = new Map(); // url -> { t, body }
const TTL_MS = 5 * 60 * 1000;
/** Real network calls made (cache hits don't count): each one spends 1 API credit. */
export const stats = { calls: 0 };

export function makeClient(key) {
  return async function get(path, params = {}, { fresh = false } = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ""));
    const url = `${BASE}${path}${qs.toString() ? "?" + qs : ""}`;
    const hit = cache.get(url);
    if (!fresh && hit && Date.now() - hit.t < TTL_MS) return hit.body;

    for (let attempt = 0; attempt < 3; attempt++) {
      stats.calls++;
      const r = await fetch(url, { headers: { accept: "application/json", "x-cg-pro-api-key": key } });
      if (r.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
      if (!r.ok) {
        const text = await r.text().catch(() => "");
        const err = new Error(`CoinGecko ${r.status} on ${path}: ${text.slice(0, 200)}`);
        err.status = r.status;
        throw err;
      }
      const body = await r.json();
      cache.set(url, { t: Date.now(), body });
      return body;
    }
    throw new Error(`CoinGecko rate limit on ${path}`);
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
