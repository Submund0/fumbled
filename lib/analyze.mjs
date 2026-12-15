// Turns a wallet's swap history into "best trades" and "biggest fumbles".
// Every price and trade comes from the CoinGecko API. The scores and labels are Fumbled's own math.

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const NATIVE_SOL = "11111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
// Tokens people trade *with* (native coin, wrapped native, stablecoins), not trades worth ranking.
const EVM_NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const QUOTES = {
  solana: [SOL_MINT, NATIVE_SOL, USDC, USDT],
  eth: ["0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "0xdac17f958d2ee523a2206206994597c13d831ec7", "0x6b175474e89094c44da98b954eedeac495271d0f"],
  base: ["0x4200000000000000000000000000000000000006", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca", "0x50c5725949a6f0c72e6c4a641f24049a917db0cb"],
  bsc: ["0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", "0x55d398326f99059ff775485246999027b3197955", "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", "0xe9e7cea3dedca5984780bafc599bd69add087d56"],
  arbitrum: ["0x82af49447d8a07e3bd95bd0d56f35241523fbab1", "0xaf88d065e77c8cc2239327c5edb3a432268e5831", "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8", "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9"],
  polygon_pos: ["0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270", "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", "0x2791bca1f2de4661ed88a30c99a7a9449aa84174", "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", "0x7ceb23fd6bc0add59e62ac25578270cff1b9f619", "0x0000000000000000000000000000000000001010"],
  optimism: ["0x4200000000000000000000000000000000000006", "0x0b2c639c533813f4aa9d7837caf62653d097ff85", "0x7f5c764cbc14f9669b88837ca1490cca17c31607", "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58"],
  avax: ["0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7", "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7", "0xa7d7079b0fead91f3e65f86e8915cb59c1a4c664", "0xc7198437980c041c805a1edcba50c1ce5db95118"],
};
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"; // some indexers use it for the native coin
const QUOTE_SETS = Object.fromEntries(Object.entries(QUOTES).map(([n, list]) => [n, new Set([...list, EVM_NATIVE, ZERO_ADDRESS])]));
const isQuote = (network, addr) => QUOTE_SETS[network]?.has(addr) ?? false;

/** EVM networks scanned for 0x wallets (CoinGecko network ids). */
export const EVM_NETWORKS = ["eth", "base", "bsc", "arbitrum", "polygon_pos", "optimism", "avax"];
export const NETWORK_NAMES = { solana: "Solana", eth: "Ethereum", base: "Base", bsc: "BNB Chain", arbitrum: "Arbitrum", polygon_pos: "Polygon", optimism: "Optimism", avax: "Avalanche" };
export const isEvmAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(a);
const idOf = (network, address) => `${network}:${address}`;

const DAY = 86400;
const MAX_TRADE_PAGES = 10;     // per 30-day window (300 trades/page)
const MAX_WINDOWS_ALL_TIME = 48; // "all time" looks back at most ~4 years
const WINDOW_BATCH = 6;          // 30-day windows fetched in parallel
const QUIET_WINDOWS_TO_STOP = 6; // ~6 months with no trades ends an all-time scan
const CHART_TOP_VOLUME = 15;    // tokens charted by volume (one OHLCV call each)
const CHART_TOP_PNL = 8;        // plus the biggest winners
const MIN_FUMBLE_USD = 1;
const MIN_GIVEBACK = 0.25;      // a round trip must give back at least 25% of the peak
const MAX_USD_MISMATCH = 10;    // amount*price vs volume_in_usd off by more than this: broken trade data
const DUST = 1e-6;              // leftover under this share of what was bought counts as sold out

// Finite number or 0: API strings like "abc" or "NaN" must never reach the totals.
const num = (v) => { const n = v === null || v === undefined || v === "" ? 0 : Number(v); return Number.isFinite(n) ? n : 0; };
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

/**
 * @param {string} wallet Solana address, or an EVM (0x…) address
 * @param {{ days?: number | "all", get: (path: string, params?: object) => Promise<any>, now?: number }} opts
 */
export async function analyze(wallet, { days = "all", get, now = Math.floor(Date.now() / 1000) }) {
  const evm = isEvmAddress(wallet);
  if (evm) wallet = wallet.toLowerCase();
  const candidates = evm ? EVM_NETWORKS : ["solana"];

  const pnl = await get(`/onchain/wallets/${wallet}/pnl`, { networks: candidates.join(","), per_page: 300 }).catch(() => null);
  const pnlByToken = {};
  for (const t of list(pnl?.data?.attributes?.token_stats)) {
    if (candidates.includes(t.network) && t.address) pnlByToken[idOf(t.network, t.network === "solana" ? t.address : String(t.address).toLowerCase())] = t;
  }

  // Which chains to scan: for EVM, the ones the PnL endpoint shows activity on (scanning all of them is slow).
  let networks = candidates;
  if (evm) {
    const active = [...new Set(Object.values(pnlByToken).map((t) => t.network))];
    networks = active.length ? active : ["eth", "base", "bsc", "arbitrum"];
  }

  const trades = [];
  for (const network of networks) {
    // tokens the wallet ever bought or sold here, so an all-time scan knows when it has gone back far enough
    const traded = new Set(Object.values(pnlByToken).filter((t) => t.network === network && num(t.total_buy_count) + num(t.total_sell_count) > 0).map((t) => (network === "solana" ? t.address : String(t.address).toLowerCase())));
    const found = await fetchTrades(wallet, network, days, get, now, traded);
    trades.push(...found.map((t) => ({ ...t, network })));
  }

  const positions = buildPositions(trades, pnlByToken);

  const all = Object.values(positions);

  // Names, logos and today's price for every token (30 per call), so totals cover the whole wallet.
  const meta = await loadTokenMeta(all, get);

  // First pass without charts: realized/unrealized PnL for every token. No extra API calls.
  const prelim = new Map(all.map((p) => [p.id, scorePosition(p, meta[p.id], now)]));

  // Charts cost one call per token, so only chart the tokens that matter most:
  // the biggest by volume, plus the biggest winners (so their replay card has a chart).
  const byVolume = [...all].sort((a, b) => b.boughtUsd + b.soldUsd - (a.boughtUsd + a.soldUsd)).slice(0, CHART_TOP_VOLUME);
  const byPnl = [...all].sort((a, b) => prelim.get(b.id).finalPnl - prelim.get(a.id).finalPnl).slice(0, CHART_TOP_PNL);
  const charted = [...new Set([...byVolume, ...byPnl])];
  await Promise.all(charted.map(async (p) => {
    p.candles = await loadCandles(p.network, p.address, p.firstTs, now, get).catch(() => []);
  }));

  // Second pass with charts for those tokens. Fumbles need a chart, so only charted tokens can be fumbles.
  const chartedSet = new Set(charted.map((p) => p.id));
  const results = all.map((p) => {
    if (chartedSet.has(p.id)) return scorePosition(p, meta[p.id], now);
    return { ...prelim.get(p.id), type: null, fumbleUsd: 0, paperHands: null };
  });

  // Best trades must rest on buys we saw: not airdrops, and not mostly tokens that came in from outside.
  const best = results.filter((r) => r.finalPnl >= 0.01 && r.boughtUsd > 0 && !r.unknownCost && r.outsideSold <= 0.5 * r.soldUsd).sort((a, b) => b.finalPnl - a.finalPnl).slice(0, 8);
  const fumbles = results.filter((r) => r.fumbleUsd >= MIN_FUMBLE_USD).sort((a, b) => b.fumbleUsd - a.fumbleUsd).slice(0, 8);

  const closed = results.filter((r) => r.soldAmt > 0 && !r.unknownCost);
  const wins = closed.filter((r) => r.realized > 0).length;

  return {
    wallet,
    chain: evm ? "evm" : "solana",
    networks,
    days,
    generatedAt: new Date(now * 1000).toISOString(),
    summary: {
      trades: trades.length,
      tokens: all.length,
      charted: charted.length,
      realized: results.reduce((s, r) => s + r.realized, 0),
      unrealized: results.reduce((s, r) => s + r.unrealized, 0),
      winRate: closed.length ? wins / closed.length : null,
      leftOnTable: results.reduce((s, r) => s + r.fumbleUsd, 0),
      allTimeRealized: pnl?.data?.attributes ? num(pnl.data.attributes.total_realized_pnl_usd) : null,
    },
    best,
    fumbles,
  };
}

// ---------- data loading ----------

async function fetchTrades(wallet, network, days, get, now, tradedTokens) {
  // The trades endpoint takes windows of at most 30 days, so walk back in 30-day windows.
  const allTime = days === "all";
  const maxWindows = allTime ? MAX_WINDOWS_ALL_TIME : Math.ceil(days / 30);
  const floor = allTime ? 0 : now - days * DAY;
  const out = [];
  const seenTokens = new Set();
  let emptyStreak = 0;

  for (let w = 0; w < maxWindows; w += WINDOW_BATCH) {
    // a few windows at a time, in parallel
    const batch = [];
    for (let i = w; i < Math.min(w + WINDOW_BATCH, maxWindows); i++) {
      const end = now - i * 30 * DAY;
      const start = Math.max(end - 30 * DAY, floor);
      if (end <= floor) break;
      batch.push(fetchWindow(wallet, network, start, end, get));
    }
    if (!batch.length) break;
    for (const trades of await Promise.all(batch)) {
      out.push(...trades);
      const norm = (a) => (network === "solana" ? a : String(a).toLowerCase());
      for (const t of trades) { seenTokens.add(norm(t.from_token_address)); seenTokens.add(norm(t.to_token_address)); }
      emptyStreak = trades.length ? 0 : emptyStreak + 1;
    }
    if (allTime) {
      const missing = [...tradedTokens].some((a) => !seenTokens.has(a));
      // Stop once every token from the all-time PnL has shown up. Without that list to go on,
      // stop after a long quiet stretch. Otherwise keep going back, up to the cap.
      if (tradedTokens.size && !missing && out.length) break;
      if (!tradedTokens.size && emptyStreak >= QUIET_WINDOWS_TO_STOP) break;
    }
  }

  // de-dupe across window edges
  const seen = new Set();
  return out.filter((t) => {
    const k = `${t.tx_hash}:${t.from_token_address}:${t.to_token_address}:${t.from_token_amount}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function fetchWindow(wallet, network, start, end, get) {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_TRADE_PAGES; page++) {
    const r = await get(`/onchain/networks/${network}/wallets/${wallet}/trades`, {
      from: String(start), to: String(end), per_page: 300, cursor,
    });
    out.push(...list(list(r?.data).map((d) => d.attributes)));
    cursor = r?.meta?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

async function loadCandles(network, address, firstTs, now, get) {
  const span = now - firstTs;
  // ~4h candles up to ~160 days, daily beyond that.
  const [tf, agg, step] = span < 160 * DAY ? ["hour", 4, 4 * 3600] : ["day", 1, DAY];
  const limit = Math.min(1000, Math.ceil(span / step) + 30);
  const r = await get(`/onchain/networks/${network}/tokens/${address}/ohlcv/${tf}`, {
    aggregate: agg, limit, currency: "usd",
  });
  return (Array.isArray(r?.data?.attributes?.ohlcv_list) ? r.data.attributes.ohlcv_list : [])
    .filter(Array.isArray)
    .map(([t, o, h, l, c]) => ({ t: num(t), o: num(o), h: num(h), l: num(l), c: num(c) }))
    // drop broken candles and any past `now`
    .filter((c) => c.t > 0 && c.t <= now && c.c > 0)
    .map((c) => ({ ...c, o: c.o || c.c, h: Math.max(c.h, c.o || c.c, c.c), l: Math.min(c.l || c.c, c.o || c.c, c.c) }))
    .sort((a, b) => a.t - b.t);
}

async function loadTokenMeta(positions, get) {
  const meta = {};
  const byNetwork = {};
  for (const p of positions) (byNetwork[p.network] ||= []).push(p.address);
  for (const [network, addresses] of Object.entries(byNetwork)) for (let i = 0; i < addresses.length; i += 30) {
    const chunk = addresses.slice(i, i + 30);
    const r = await get(`/onchain/networks/${network}/tokens/multi/${chunk.join(",")}`).catch(() => null);
    for (const d of list(r?.data)) {
      const a = d.attributes || {};
      if (!a.address) continue;
      meta[idOf(network, network === "solana" ? a.address : String(a.address).toLowerCase())] = { symbol: a.symbol, name: a.name, image: typeof a.image_url === "string" && !a.image_url.endsWith("missing.png") ? a.image_url : null, price: a.price_usd == null || !Number.isFinite(Number(a.price_usd)) ? null : num(a.price_usd) };
    }
  }
  return meta;
}

// ---------- positions ----------

function buildPositions(trades, pnlByToken) {
  const sorted = trades.filter((t) => Number.isFinite(Date.parse(t.block_timestamp)))
    .sort((a, b) => Date.parse(a.block_timestamp) - Date.parse(b.block_timestamp));
  const pos = {};
  for (const t of sorted) {
    if (t.is_anomalous) continue; // CoinGecko flags trades with broken prices
    const ts = Math.floor(Date.parse(t.block_timestamp) / 1000);
    const usd = num(t.volume_in_usd);
    // The wallet received `to_token` and gave `from_token`. Track whichever side isn't a quote token.
    const legs = [];
    const net = t.network || "solana";
    const norm = (a) => (net === "solana" ? a : String(a).toLowerCase());
    const to = norm(t.to_token_address), from = norm(t.from_token_address);
    if (!isQuote(net, to)) legs.push({ side: "buy", token: to, amt: num(t.to_token_amount), price: num(t.price_to_in_usd) });
    if (!isQuote(net, from)) legs.push({ side: "sell", token: from, amt: num(t.from_token_amount), price: num(t.price_from_in_usd) });
    for (const leg of legs) {
      if (!(leg.amt > 0) || !(leg.price > 0) || !leg.token) continue;
      // amount*price and volume_in_usd should agree; way off means unscaled amounts or a broken price
      const guess = leg.amt * leg.price;
      if (usd > 0 && (guess > usd * MAX_USD_MISMATCH || guess * MAX_USD_MISMATCH < usd)) continue;
      const id = idOf(net, leg.token);
      const p = (pos[id] ||= newPosition(net, leg.token, pnlByToken[id]));
      const value = usd || guess;
      p.firstTs ??= ts;
      p.lastTs = ts;
      // price actually paid/received, so the replay, cost and paper-hands math all agree
      p.events.push({ t: ts, side: leg.side, amt: leg.amt, price: value / leg.amt, usd: value, tx: t.tx_hash, dex: t.pool_dex || null });
      if (t.pool_dex) p.dexUsd[t.pool_dex] = (p.dexUsd[t.pool_dex] || 0) + value;
      if (leg.side === "buy") {
        p.boughtUsd += value; p.boughtAmt += leg.amt;
      } else {
        p.soldUsd += value; p.soldAmt += leg.amt;
      }
    }
  }
  // same second (same block): buys first, so a sell never runs ahead of the buy it closes
  for (const p of Object.values(pos)) p.events.sort((a, b) => a.t - b.t || (a.side === "buy" ? 0 : 1) - (b.side === "buy" ? 0 : 1));
  return pos;
}

function newPosition(network, address, stats) {
  return {
    id: idOf(network, address),
    network,
    address,
    symbol: stats?.symbol, name: stats?.name,
    // average buy price from the all-time PnL endpoint, for tokens bought before our window
    fallbackAvgBuy: stats ? num(stats.average_buy_price_usd) : 0,
    events: [], dexUsd: {}, boughtUsd: 0, boughtAmt: 0, soldUsd: 0, soldAmt: 0, firstTs: null, lastTs: null, candles: [],
  };
}

// ---------- scoring ----------

function scorePosition(p, meta, now) {
  const candles = p.candles;
  // today's price: CoinGecko's token price (0 for a dead token), else the last candle, else the last trade
  const currentPrice = meta?.price ?? candles.at(-1)?.c ?? p.events.at(-1).price;

  // Replay the position over time: events + candles merged in time order.
  let held = 0, cost = 0, realized = 0, unknownCost = false, outsideSold = 0;
  let peakPnl = -Infinity, peakAt = null, peakPrice = null;
  let missed = 0; // paper hands: value lost by selling before a later high
  const sells = [];
  let ei = 0;
  const ev = p.events;

  // Cost of tokens that arrived outside these trades (transfers, airdrops, older history):
  // the wallet's own average buy price, else CoinGecko's all-time average, else unknown.
  const outsideCost = () => (p.boughtAmt > 0 ? p.boughtUsd / p.boughtAmt : p.fallbackAvgBuy || null);
  const applyEvent = (e) => {
    if (e.side === "buy") { held += e.amt; cost += e.usd; return; }
    const fromHeld = Math.min(e.amt, Math.max(held, 0));
    const extra = e.amt - fromHeld; // sold more than these trades ever bought
    if (fromHeld > 0) {
      const avg = cost / held;
      realized += e.usd * (fromHeld / e.amt) - avg * fromHeld;
      cost -= avg * fromHeld; held -= fromHeld;
      if (held <= Math.max(p.boughtAmt * DUST, 1e-12)) { held = 0; cost = 0; } // rounding dust
    }
    if (extra > Math.max(p.boughtAmt * DUST, 1e-12)) {
      const c = outsideCost();
      if (c == null) unknownCost = true; // no idea what these cost: count the sale as break-even
      else realized += e.usd * (extra / e.amt) - c * extra;
      outsideSold += e.usd * (extra / e.amt);
    }
    sells.push(e);
  };

  const track = (t, high) => {
    const pnlNow = realized + held * high - cost;
    if ((held > 0 || realized !== 0) && pnlNow > peakPnl) { peakPnl = pnlNow; peakAt = t; peakPrice = high; }
  };

  // candle length (4h or 1d): the smallest gap, since OHLCV skips candles with no trades
  let step = Infinity;
  for (let i = 1; i < candles.length; i++) if (candles[i].t > candles[i - 1].t) step = Math.min(step, candles[i].t - candles[i - 1].t);
  if (!Number.isFinite(step)) step = 4 * 3600;
  for (const c of candles) {
    while (ei < ev.length && ev[ei].t <= c.t + step) { applyEvent(ev[ei]); track(ev[ei].t, ev[ei].price); ei++; }
    // Closes, not highs: a single wick in a thin pool is not a price anyone could really sell at.
    if (c.t >= p.firstTs) track(c.t, c.c);
  }
  while (ei < ev.length) { applyEvent(ev[ei]); track(ev[ei].t, ev[ei].price); ei++; }

  const unrealized = held * currentPrice - cost;
  const finalPnl = realized + unrealized;

  // Paper hands: for each sell, the highest candle CLOSE afterwards. Highs are skipped on purpose:
  // in thin pools a single wick can print a price nobody could have sold at, which used to turn
  // old tokens (e.g. MBOX on BNB Chain) into huge fake "left on the table" numbers.
  let bestSell = null;
  for (const s of sells) {
    const after = candles.filter((c) => c.t > s.t);
    if (!after.length) continue;
    const top = after.reduce((m, c) => (c.c > m.c ? c : m));
    if (top.c > s.price * 1.1) {
      const extra = s.amt * (top.c - s.price);
      if (extra > missed) { missed = extra; bestSell = { ...s, peakAfter: { t: top.t, price: top.c } }; } // the sell behind `missed`
    }
  }

  // Round trip only counts if the trade was meaningfully green at some point; a plain loss isn't a fumble.
  const wasGreen = peakPnl > Math.max(1, 0.1 * p.boughtUsd);
  // ...and gave back a real share of it: keeping 94% of a win is not a round trip.
  // Only the gain that was given back is a fumble: below break-even it's a plain loss, so cap at the peak.
  const roundTrip = wasGreen && peakPnl - finalPnl >= MIN_GIVEBACK * peakPnl ? Math.min(peakPnl, peakPnl - finalPnl) : 0;
  let type = null, fumbleUsd = 0;
  if (missed > roundTrip && missed > 0) { type = "paper_hands"; fumbleUsd = missed; }
  else if (roundTrip > 0) { type = held > 0 ? "bag_holder" : "round_trip"; fumbleUsd = roundTrip; }

  const symbol = meta?.symbol || p.symbol || p.address.slice(0, 4);
  return {
    address: p.address,
    network: p.network,
    networkName: NETWORK_NAMES[p.network] || p.network,
    symbol,
    name: meta?.name || p.name || symbol,
    image: meta?.image || null,
    boughtUsd: p.boughtUsd, soldUsd: p.soldUsd, soldAmt: p.soldAmt,
    stillHolding: held > 0,
    heldAmt: held,
    currentPrice,
    realized, unrealized, finalPnl,
    roi: p.boughtUsd > 0 ? finalPnl / p.boughtUsd : null,
    unknownCost,
    outsideSold, // USD of sales of tokens that came from outside the scanned trades
    peak: peakAt ? { t: peakAt, price: peakPrice, pnl: peakPnl } : null,
    paperHands: bestSell ? { soldAt: { t: bestSell.t, price: bestSell.price, amt: bestSell.amt }, peakAfter: bestSell.peakAfter, missed } : null,
    type,
    fumbleUsd,
    // for the replay card: candles from a bit before the first trade to now
    chart: trimCandles(candles, p.firstTs, now),
    // DEXs this token was traded on, most volume first (from CoinGecko's pool_dex)
    dexes: Object.entries(p.dexUsd).sort((a, b) => b[1] - a[1]).map(([d]) => d),
    events: ev.map(({ t, side, price, usd, dex }) => ({ t, side, price, usd, dex })),
  };
}

function trimCandles(candles, firstTs, now) {
  const span = Math.max(now - firstTs, DAY);
  const from = firstTs - span * 0.15;
  const cs = candles.filter((c) => c.t >= from);
  // keep the card light: at most ~160 points
  const step = Math.max(1, Math.ceil(cs.length / 160));
  const out = [];
  for (let i = 0; i < cs.length; i += step) {
    const group = cs.slice(i, i + step);
    out.push({ t: group[0].t, o: group[0].o, h: Math.max(...group.map((g) => g.h)), l: Math.min(...group.map((g) => g.l)), c: group.at(-1).c });
  }
  return out;
}
