// GET /api/analyze?wallet=<address>&days=<30|60|90|180|365|all>
// Shared by the local server (server.mjs) and the Vercel function (api/analyze.js).
import { analyze, NETWORK_NAMES } from "./analyze.mjs";
import { makeClient, stats } from "./cg.mjs";
import { makeDemoClient, DEMO_WALLET } from "./demo.mjs";

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DAYS = [30, 60, 90, 180, 365];

// Time budget per request. Vercel kills the function at 60s (maxDuration), so we stop early
// and return what we have instead of a generic 500/504.
//  - SOFT: stop walking back through trade history (charts and prices still get fetched).
//  - HARD: cancel every CoinGecko call still running; analyze() finishes with what it has.
const SOFT_MS = Number(process.env.FUMBLED_SOFT_BUDGET_MS) || 30_000;
const HARD_MS = Number(process.env.FUMBLED_HARD_BUDGET_MS) || 47_000;
const GRACE_MS = 5_000; // after HARD, if analyze() still hasn't returned, answer 504 ourselves

const inflight = new Map(); // de-dupe concurrent requests for the same wallet + period
let client = null;

function liveClient() {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return null;
  return (client ||= makeClient(key));
}

export function json(res, status, body, headers = {}) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

/**
 * Wraps the CoinGecko client with the time budget. analyze.mjs is untouched: it only sees `get`.
 * Trades calls that can't run (out of time, or rate-limited after some data already came in)
 * answer "no more trades", so analyze() wraps up with what it has. Other calls (PnL, prices,
 * charts) throw, and analyze() already tolerates those failing.
 */
function budgetedGet(inner, t0) {
  const soft = t0 + SOFT_MS, hard = t0 + HARD_MS;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(0, hard - Date.now()));
  const state = { reasons: new Set(), tradesOk: 0, done: () => clearTimeout(timer) };
  const EMPTY_TRADES = { data: [], meta: {} };

  const get = async (path, params) => {
    const isTrades = /\/wallets\/[^/]+\/trades$/.test(path);
    const now = Date.now();
    if (now >= hard || (isTrades && now >= soft)) {
      state.reasons.add("time");
      if (isTrades) return EMPTY_TRADES;
      throw Object.assign(new Error("time budget"), { code: "deadline" });
    }
    try {
      const r = await inner(path, params, { signal: ctrl.signal, deadline: hard });
      if (isTrades) state.tradesOk++;
      return r;
    } catch (e) {
      if (e.code === "bad_key") throw e;
      // A wallet with no activity on one EVM chain can 404: that's just "no trades there".
      if (isTrades && e.code === "not_found") return EMPTY_TRADES;
      // A dead or unknown token has no chart or price on CoinGecko (404/400). That's normal data, not a
      // failed scan: let analyze skip it as before, without flagging the whole result as partial.
      if (!isTrades && (e.code === "not_found" || e.code === "bad_request")) throw e;
      if (e.code === "deadline") state.reasons.add("time");
      else if (e.code === "rate_limited") state.reasons.add("rate");
      else state.reasons.add("upstream");
      // Nothing fetched yet: a real error is more honest than an empty "partial" result.
      if (isTrades && state.tradesOk === 0) throw e;
      if (isTrades) return EMPTY_TRADES;
      throw e;
    }
  };
  return { get, state };
}

const NOTES = {
  time: "This wallet has a lot of history (or CoinGecko was slow), so Fumbled stopped early to stay within the time limit. Some older trades or charts may be missing. Try a shorter period, or run it again (data already fetched stays cached for a few minutes).",
  rate: "CoinGecko's rate limit was hit mid-scan, so some trades, prices or charts are missing. Try again in a minute.",
  upstream: "Some CoinGecko requests failed, so some trades, prices or charts are missing. Try again in a minute.",
};

function errorResponse(e) {
  switch (e?.code) {
    case "bad_key": return [503, "The server's CoinGecko API key was rejected, so live wallets can't be analyzed right now. The demo wallet still works."];
    case "rate_limited": return [429, "CoinGecko's rate limit was reached. Wait a minute and try again, or try the demo wallet.", { "retry-after": "60" }];
    case "not_found":
    case "bad_request": return [400, "CoinGecko couldn't read that wallet. Check that it's a valid Solana address or EVM (0x…) address."];
    case "network":
    case "upstream": return [502, "Couldn't get data from CoinGecko right now. Try again in a moment, or try the demo wallet."];
    case "deadline": return [504, "This wallet took too long to analyze. Try a shorter period (e.g. 90 days)."];
    default: return [500, "Something went wrong while analyzing this wallet. Try again, or try the demo wallet."];
  }
}

function parseDays(raw) {
  if (raw == null || raw === "" || raw === "all") return "all";
  const n = Number(raw);
  return DAYS.includes(n) ? n : null;
}

function runAnalysis(wallet, days, demo, live) {
  if (demo) return analyze(DEMO_WALLET, { days, get: makeDemoClient() }).then((r) => ({ ...r, partial: false }));
  const t0 = Date.now(), calls0 = stats.calls;
  const { get, state } = budgetedGet(live, t0);
  const work = analyze(wallet, { days, get }).then((r) => {
    const reasons = [...state.reasons];
    const partial = reasons.length > 0;
    const out = { ...r, partial };
    if (partial) { out.partialReasons = reasons; out.note = NOTES[reasons.includes("time") ? "time" : reasons.includes("rate") ? "rate" : "upstream"]; }
    else if (!r.summary.trades) out.note = `No swaps found for this wallet ${days === "all" ? "" : `in the last ${days} days `}on ${(r.networks || []).map((n) => NETWORK_NAMES[n] || n).join(", ") || "the scanned chains"}.`;
    console.log(`Analyzed ${wallet.slice(0, 4)}…${wallet.slice(-4)} (${days === "all" ? "all time" : days + "d"}): ${r.summary.trades} swaps, ${r.summary.tokens} tokens · ${stats.calls - calls0} API calls · ${((Date.now() - t0) / 1000).toFixed(1)}s${partial ? ` · PARTIAL (${reasons.join(",")})` : ""}`);
    return out;
  }).finally(state.done);
  // Last resort: if analyze() somehow doesn't finish after the hard budget, fail cleanly before the platform does.
  let guard;
  const timeout = new Promise((_, reject) => {
    guard = setTimeout(() => reject(Object.assign(new Error("analysis timeout"), { code: "deadline" })), HARD_MS + GRACE_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(guard));
}

// ---------- abuse limits ----------
// Every live analysis spends CoinGecko credits, and the endpoint is public. A script looping random
// wallets could drain the monthly credits in hours, so cap new live analyses per IP and per instance.
// In-memory, so it's per serverless instance: a speed bump, not a wall (cached results don't count).
const WINDOW_MS = 10 * 60_000;
const PER_IP = Number(process.env.FUMBLED_LIMIT_PER_IP || 8);         // new live analyses per IP per 10 min
const PER_INSTANCE = Number(process.env.FUMBLED_LIMIT_GLOBAL || 120); // per instance per 10 min
const hits = new Map(); // ip -> timestamps
let globalHits = [];
function overLimit(ip, now = Date.now()) {
  globalHits = globalHits.filter((t) => now - t < WINDOW_MS);
  const mine = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (mine.length >= PER_IP) return Math.ceil((WINDOW_MS - (now - mine[0])) / 1000);
  if (globalHits.length >= PER_INSTANCE) return Math.ceil((WINDOW_MS - (now - globalHits[0])) / 1000);
  mine.push(now); globalHits.push(now); hits.set(ip, mine);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  return 0;
}

export async function handleAnalyze(res, url, method = "GET", ip = "unknown") {
  // GET only. No CORS headers on purpose: the page calls this same-origin, and other sites
  // shouldn't be able to spend this server's CoinGecko credits from a browser.
  if (method !== "GET") return json(res, 405, { error: "Use GET." }, { allow: "GET" });

  const wallet = (url.searchParams.get("wallet") || "").trim().slice(0, 100);
  const days = parseDays(url.searchParams.get("days"));
  if (days === null) return json(res, 400, { error: "days must be one of 30, 60, 90, 180, 365 or all." });
  if (!wallet) return json(res, 400, { error: "Paste a Solana or EVM (0x…) wallet address, or try the demo." });
  const demo = wallet === "demo" || wallet === DEMO_WALLET;
  if (!demo && !SOLANA_ADDRESS.test(wallet) && !EVM_ADDRESS.test(wallet)) return json(res, 400, { error: "That doesn't look like a Solana or EVM (0x…) address." });
  const live = liveClient();
  if (!demo && !live) return json(res, 503, { error: "Live analysis isn't configured on this server (no CoinGecko API key). Try the demo wallet." });

  const key = `${demo ? "demo" : EVM_ADDRESS.test(wallet) ? wallet.toLowerCase() : wallet}:${days}`;
  try {
    let p = inflight.get(key);
    if (!p) {
      if (!demo) {
        const wait = overLimit(ip);
        if (wait) return json(res, 429, { error: "Too many wallets analyzed from this connection. Wait a few minutes, or try the demo wallet." }, { "retry-after": String(wait) });
      }
      p = runAnalysis(wallet, days, demo, live);
      inflight.set(key, p);
      p.then((r) => {
        // keep full results ~1 min; drop partial ones right away so a retry can go further
        if (r.partial) inflight.delete(key);
        else setTimeout(() => inflight.delete(key), 60_000).unref?.();
      }, () => inflight.delete(key));
    }
    const result = await p;
    // Full results can sit in Vercel's CDN for a few minutes (same wallet+period = no extra API credits).
    const cache = result.partial ? "no-store" : demo ? "public, max-age=0, s-maxage=3600" : "public, max-age=0, s-maxage=300, stale-while-revalidate=600";
    json(res, 200, { ...result, demo }, { "cache-control": cache });
  } catch (e) {
    const [status, error, headers] = errorResponse(e);
    console.error(`[analyze] ${status} ${e?.code || "error"}: ${e?.code ? e.message : e?.stack || e}`);
    json(res, status, { error }, headers);
  }
}

export function hasLiveKey() {
  return !!process.env.COINGECKO_API_KEY;
}

// GET /api/usage -> this month's CoinGecko credits, from the /key endpoint (the key itself never leaves the server).
// Local only: the front end calls it only on localhost, and it is not deployed to Vercel (.vercelignore).
let usageCache = null; // { t, body }
export async function handleUsage(res) {
  const live = liveClient();
  if (!live) return json(res, 200, { live: false });
  if (usageCache && Date.now() - usageCache.t < 30_000) return json(res, 200, usageCache.body);
  try {
    const k = await live("/key", {}, { fresh: true });
    const body = {
      live: true,
      used: k.current_total_monthly_calls ?? null,
      limit: k.monthly_call_credit ?? null,
    };
    usageCache = { t: Date.now(), body };
    json(res, 200, body);
  } catch (e) {
    json(res, 200, { live: true, error: e.code === "bad_key" ? "key rejected" : "unavailable" });
  }
}
