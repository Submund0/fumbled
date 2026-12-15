// Tiny CoinGecko Pro API client. Server-side only: the key never reaches the browser.
// The key travels only in a header (never in the URL), and errors/logs carry the endpoint path
// and status only, never the key, the full URL or CoinGecko's raw response body.
const BASE = "https://pro-api.coingecko.com/api/v3";
const cache = new Map(); // url -> { t, body }
const TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 2000;
const MAX_ATTEMPTS = 4;
const MAX_WAIT_MS = 10_000; // never sleep longer than this for one retry
/** Real network calls made (cache hits don't count): each one spends 1 API credit. */
export const stats = { calls: 0 };

/** Error with a short, user-safe message and a `code` the handler maps to an HTTP status. */
export class CgError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;     // "bad_key" | "rate_limited" | "not_found" | "bad_request" | "upstream" | "network" | "deadline"
    this.status = status; // CoinGecko HTTP status, if any
  }
}

/**
 * get(path, params, { fresh, signal, deadline })
 *   signal   - AbortSignal to cancel the request
 *   deadline - epoch ms; retries/backoff never wait past it
 */
export function makeClient(key) {
  return async function get(path, params = {}, { fresh = false, signal, deadline } = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ""));
    const url = `${BASE}${path}${qs.toString() ? "?" + qs : ""}`;
    const hit = cache.get(url);
    if (!fresh && hit && Date.now() - hit.t < TTL_MS) return hit.body;

    let last;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        const wait = last.waitMs ?? Math.min(MAX_WAIT_MS, 800 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 300);
        if (deadline && Date.now() + wait > deadline) break; // no time left to wait: give up now
        await sleep(Math.min(wait, MAX_WAIT_MS), signal);
      }
      let r;
      try {
        stats.calls++;
        r = await fetch(url, { headers: { accept: "application/json", "x-cg-pro-api-key": key }, signal });
      } catch (e) {
        if (signal?.aborted) throw new CgError("deadline", "Request cancelled (time budget).");
        last = { err: new CgError("network", "Couldn't reach the CoinGecko API.") };
        continue; // network blip: retry
      }
      if (r.ok) {
        const body = await r.json().catch(() => null);
        if (body === null) { last = { err: new CgError("upstream", "CoinGecko returned an unreadable response.", r.status) }; continue; }
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
        cache.set(url, { t: Date.now(), body });
        return body;
      }
      await r.body?.cancel?.().catch(() => {});
      if (r.status === 429) { last = { err: new CgError("rate_limited", "CoinGecko rate limit reached.", 429), waitMs: retryAfterMs(r) }; continue; }
      if (r.status >= 500) { last = { err: new CgError("upstream", `CoinGecko is having trouble (HTTP ${r.status}).`, r.status) }; continue; }
      // 4xx other than 429: retrying won't help
      console.warn(`[cg] HTTP ${r.status} on ${redact(path)}`);
      if (r.status === 401 || r.status === 403) throw new CgError("bad_key", "CoinGecko rejected the API key.", r.status);
      if (r.status === 404) throw new CgError("not_found", "CoinGecko has no data for that.", r.status);
      throw new CgError("bad_request", `CoinGecko refused the request (HTTP ${r.status}).`, r.status);
    }
    const err = last?.err || new CgError("deadline", "Out of time.");
    console.warn(`[cg] giving up on ${redact(path)}: ${err.code}${err.status ? " " + err.status : ""}`);
    throw err;
  };
}

// Retry-After is seconds or an HTTP date. Default 2s if missing.
function retryAfterMs(r) {
  const h = r.headers.get("retry-after");
  if (!h) return 2000 + Math.floor(Math.random() * 500);
  const s = Number(h);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const d = Date.parse(h);
  return Number.isFinite(d) ? Math.max(0, d - Date.now()) : 2000;
}

// Logs show the endpoint shape, not the wallet address.
const redact = (path) => path.replace(/(wallets\/)[^/]+/, "$1…");

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CgError("deadline", "Request cancelled (time budget)."));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.("abort", () => { clearTimeout(t); reject(new CgError("deadline", "Request cancelled (time budget).")); }, { once: true });
  });
}
