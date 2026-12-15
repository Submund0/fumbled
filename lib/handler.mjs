// GET /api/analyze?wallet=<address>&days=<30|90|180|365|all>
// Shared by the local server (server.mjs) and the Vercel function (api/analyze.js).
import { analyze } from "./analyze.mjs";
import { makeClient, stats } from "./cg.mjs";
import { makeDemoClient, DEMO_WALLET } from "./demo.mjs";

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const inflight = new Map(); // de-dupe concurrent requests for the same wallet
let client = null;

function liveClient() {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return null;
  return (client ||= makeClient(key));
}

export function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export async function handleAnalyze(res, url) {
  const wallet = (url.searchParams.get("wallet") || "").trim();
  const d = url.searchParams.get("days");
  const days = [30, 60, 90, 180, 365].includes(Number(d)) ? Number(d) : "all";
  const demo = wallet === "demo" || wallet === DEMO_WALLET;
  const live = liveClient();
  if (!demo && !SOLANA_ADDRESS.test(wallet) && !EVM_ADDRESS.test(wallet)) return json(res, 400, { error: "That doesn't look like a Solana or EVM (0x…) address." });
  if (!demo && !live) return json(res, 503, { error: "No COINGECKO_API_KEY set on the server. Add it to .env, or try the demo." });

  const key = `${demo ? "demo" : EVM_ADDRESS.test(wallet) ? wallet.toLowerCase() : wallet}:${days}`;
  try {
    if (!inflight.has(key)) {
      const t0 = Date.now(), calls0 = stats.calls;
      const p = analyze(demo ? DEMO_WALLET : wallet, { days, get: demo ? makeDemoClient() : live });
      p.then((r) => {
        if (!demo) console.log(`Analyzed ${wallet.slice(0, 4)}…${wallet.slice(-4)} (${days === "all" ? "all time" : days + "d"}): ${r.summary.trades} swaps, ${r.summary.tokens} tokens · ${stats.calls - calls0} API credits · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        setTimeout(() => inflight.delete(key), 60_000); // keep a result ~1 min
      }, () => inflight.delete(key));
      inflight.set(key, p);
    }
    const result = await inflight.get(key);
    json(res, 200, { ...result, demo });
  } catch (e) {
    console.error(e);
    json(res, 502, { error: e.status === 401 ? "CoinGecko rejected the API key." : String(e.message || e) });
  }
}

export function hasLiveKey() {
  return !!process.env.COINGECKO_API_KEY;
}

// GET /api/usage -> this month's CoinGecko credits, from the /key endpoint (the key itself never leaves the server)
export async function handleUsage(res) {
  const live = liveClient();
  if (!live) return json(res, 200, { live: false });
  try {
    const k = await live("/key", {}, { fresh: true });
    json(res, 200, {
      live: true,
      used: k.current_total_monthly_calls ?? null,
      limit: k.monthly_call_credit ?? null,
      remaining: k.current_remaining_monthly_calls ?? null,
      perMinute: k.rate_limit_request_per_minute ?? null,
    });
  } catch (e) {
    json(res, 200, { live: true, error: e.status === 401 ? "key rejected" : "unavailable" });
  }
}
