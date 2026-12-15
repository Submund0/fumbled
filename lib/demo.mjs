// Demo mode: a fake wallet with scripted stories, served in the same shape as the CoinGecko API,
// so the real analysis code runs unchanged. Clearly labeled "demo data" in the UI.
import { SOL_MINT } from "./analyze.mjs";

export const DEMO_WALLET = "DemoFumb1edWa11et1111111111111111111111111";
const DAY = 86400;

// t = days ago, m = price multiple of the start price
const STORIES = [
  { address: "DemoPaperHands1111111111111111111111111111", symbol: "WIFHAT", name: "dogwifhat hat", p0: 0.0021,
    path: [[80, 1], [74, 1.6], [70, 4.1], [66, 3.2], [55, 9], [45, 22], [38, 31], [30, 18], [10, 24], [0, 21]],
    trades: [["buy", 78, 60], ["sell", 68, 1]], dex: "raydium" },
  { address: "DemoRoundTrip11111111111111111111111111111", symbol: "MOODOG", name: "Moo Dog", p0: 0.00034,
    path: [[60, 1], [55, 2.5], [50, 6], [47, 9.2], [44, 5], [40, 2.1], [35, 0.7], [20, 0.55], [0, 0.4]],
    trades: [["buy", 58, 120], ["sell", 36, 1]], dex: "pumpswap" },
  { address: "DemoBestTrade11111111111111111111111111111", symbol: "SOLCAT", name: "Sol Cat", p0: 0.012,
    path: [[50, 1], [45, 1.8], [40, 3.6], [36, 5.4], [34, 5.6], [30, 3], [15, 1.9], [0, 1.4]],
    trades: [["buy", 49, 250], ["sell", 35, 0.6], ["sell", 33.5, 1]], dex: "meteora" },
  { address: "DemoBagHolder11111111111111111111111111111", symbol: "PEPEX", name: "Pepe Extreme", p0: 0.0009,
    path: [[40, 1], [35, 2.2], [28, 6.1], [24, 4], [15, 1.5], [5, 0.5], [0, 0.42]],
    trades: [["buy", 39, 180]], dex: "pumpswap" },
  { address: "DemoSmallWin11111111111111111111111111111", symbol: "JUPI", name: "Jupi", p0: 0.85,
    path: [[30, 1], [25, 1.15], [20, 1.4], [15, 1.3], [8, 1.5], [0, 1.6]],
    trades: [["buy", 29, 400], ["sell", 19, 1]], dex: "orca" },
  { address: "DemoRugged111111111111111111111111111111", symbol: "RUGME", name: "Totally Safe Token", p0: 0.05,
    path: [[25, 1], [23, 1.3], [22, 0.2], [20, 0.04], [0, 0.03]],
    trades: [["buy", 24, 90], ["sell", 19, 1]], dex: "raydium" },
];

function rng(seed) { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

function priceAt(story, daysAgo) {
  const p = story.path;
  if (daysAgo >= p[0][0]) return story.p0 * p[0][1];
  for (let i = 0; i < p.length - 1; i++) {
    const [d0, m0] = p[i], [d1, m1] = p[i + 1];
    if (daysAgo <= d0 && daysAgo >= d1) {
      const f = (d0 - daysAgo) / (d0 - d1 || 1);
      return story.p0 * Math.exp(Math.log(m0) + (Math.log(m1) - Math.log(m0)) * f);
    }
  }
  return story.p0 * p.at(-1)[1];
}

export function makeDemoClient(now = Math.floor(Date.now() / 1000)) {
  const candles = {};
  for (const [i, s] of STORIES.entries()) {
    const r = rng(1000 + i * 77);
    const list = [];
    for (let t = now - 90 * DAY; t <= now; t += 4 * 3600) {
      const base = priceAt(s, (now - t) / DAY);
      const o = base * (1 + (r() - 0.5) * 0.08), c = base * (1 + (r() - 0.5) * 0.08);
      list.push([t, o, Math.max(o, c) * (1 + r() * 0.06), Math.min(o, c) * (1 - r() * 0.06), c, 1000 + r() * 1e5]);
    }
    candles[s.address] = list.reverse(); // API returns newest first
  }

  const trades = [];
  for (const s of STORIES) {
    let held = 0;
    for (const [side, daysAgo, x] of s.trades) {
      const t = now - daysAgo * DAY;
      const price = priceAt(s, daysAgo);
      const solPrice = 180;
      if (side === "buy") {
        const amt = x / price; held += amt;
        trades.push(trade(t, "buy", SOL_MINT, s.address, x / solPrice, amt, solPrice, price, x, s.dex));
      } else {
        const amt = held * x; held -= amt;
        trades.push(trade(t, "sell", s.address, SOL_MINT, amt, (amt * price) / solPrice, price, solPrice, amt * price, s.dex));
      }
    }
  }

  return async function get(path, params = {}) {
    await new Promise((r) => setTimeout(r, 40));
    if (path.endsWith("/trades")) {
      const from = Number(params.from), to = Number(params.to);
      const data = trades.filter((t) => { const ts = Date.parse(t.attributes.block_timestamp) / 1000; return ts >= from && ts <= to; });
      return { data, meta: { next_cursor: null } };
    }
    if (path.includes("/pnl")) return { data: { attributes: { total_realized_pnl_usd: "0", token_stats: [] } } };
    if (path.includes("/tokens/multi/")) {
      const addrs = path.split("/tokens/multi/")[1].split(",");
      return { data: STORIES.filter((s) => addrs.includes(s.address)).map((s) => ({ attributes: { address: s.address, symbol: s.symbol, name: s.name, image_url: null, price_usd: String(priceAt(s, 0)) } })) };
    }
    const m = path.match(/tokens\/([^/]+)\/ohlcv/);
    if (m) return { data: { attributes: { ohlcv_list: candles[m[1]] || [] } } };
    return { data: [] };
  };
}

function trade(t, kind, from, to, fromAmt, toAmt, pFrom, pTo, usd, dex) {
  return { attributes: {
    pool_dex: dex,
    block_timestamp: new Date(t * 1000).toISOString(), tx_hash: `demo${t}${from.slice(0, 4)}`, kind,
    from_token_address: from, to_token_address: to, from_token_amount: String(fromAmt), to_token_amount: String(toAmt),
    price_from_in_usd: String(pFrom), price_to_in_usd: String(pTo), volume_in_usd: String(usd),
  } };
}
