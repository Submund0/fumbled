// Synthetic tests for lib/analyze.mjs. No network, no deps: node test/analyze.test.mjs
import assert from "node:assert/strict";
import { analyze, SOL_MINT } from "../lib/analyze.mjs";
import { makeDemoClient, DEMO_WALLET } from "../lib/demo.mjs";

const NOW = 1765843200; // fixed clock
const H4 = 4 * 3600, DAY = 86400;
const WALLET = "Test1111111111111111111111111111111111111111";
const EVM_WALLET = "0x1111111111111111111111111111111111111111";

// Fake CoinGecko client. trades: attributes objects; candles: { [address]: [[t,o,h,l,c],...] }; meta: { [address]: price }
function fakeGet({ trades = [], candles = {}, meta = {}, pnl = [], raw = {} } = {}) {
  return async (path, params = {}) => {
    if (raw.any) return raw.any(path, params);
    if (path.includes("/pnl")) return raw.pnl ?? { data: { attributes: { total_realized_pnl_usd: "0", token_stats: pnl } } };
    if (path.endsWith("/trades")) {
      if (raw.trades) return raw.trades;
      const from = Number(params.from), to = Number(params.to);
      return { data: trades.filter((t) => { const s = Date.parse(t.block_timestamp) / 1000; return !(s >= from && s <= to) ? false : true; }).map((a) => ({ attributes: a })), meta: {} };
    }
    if (path.includes("/tokens/multi/")) {
      if (raw.multi) return raw.multi;
      const addrs = path.split("/tokens/multi/")[1].split(",");
      return { data: addrs.filter((a) => a in meta).map((a) => ({ attributes: { address: a, symbol: "T" + a.slice(-3), name: "Tok", image_url: "https://x/missing.png", price_usd: meta[a] == null ? null : String(meta[a]) } })) };
    }
    const m = path.match(/tokens\/([^/]+)\/ohlcv/);
    if (m) return raw.ohlcv ?? { data: { attributes: { ohlcv_list: [...(candles[m[1]] || [])].reverse() } } };
    return { data: [] };
  };
}

// a trade where the wallet gives `from` and gets `to`
let txn = 0;
function tr(t, from, to, fromAmt, toAmt, pFrom, pTo, usd, extra = {}) {
  return { block_timestamp: new Date(t * 1000).toISOString(), tx_hash: "tx" + txn++, from_token_address: from, to_token_address: to,
    from_token_amount: String(fromAmt), to_token_amount: String(toAmt), price_from_in_usd: String(pFrom), price_to_in_usd: String(pTo), volume_in_usd: String(usd), pool_dex: "dex", ...extra };
}
const buy = (t, tok, amt, price, usd = amt * price) => tr(t, SOL_MINT, tok, usd / 100, amt, 100, price, usd);
const sell = (t, tok, amt, price, usd = amt * price) => tr(t, tok, SOL_MINT, amt, usd / 100, price, 100, usd);
// flat 4h candles from t0 to now; fn(t) -> close (o=h=l=c unless wick)
function series(t0, fn, t1 = NOW) { const out = []; for (let t = t0; t <= t1; t += H4) { const c = fn(t); out.push([t, c, c, c, c]); } return out; }

function finiteDeep(x, path = "r") {
  if (typeof x === "number") assert.ok(Number.isFinite(x), `${path} is not finite: ${x}`);
  else if (Array.isArray(x)) x.forEach((v, i) => finiteDeep(v, `${path}[${i}]`));
  else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) finiteDeep(v, `${path}.${k}`);
}
const tok = (r, sym) => [...r.best, ...r.fumbles].find((x) => x.address.endsWith(sym));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------- demo ----------
test("demo wallet: coherent results", async () => {
  const r = await analyze(DEMO_WALLET, { get: makeDemoClient(NOW), now: NOW });
  finiteDeep(r.summary, "summary");
  assert.ok(r.best.length >= 3, "demo has best trades");
  assert.ok(r.fumbles.length >= 4, "demo has fumbles");
  for (const b of r.best) { assert.ok(b.finalPnl > 0); assert.ok(!b.unknownCost); }
  const types = new Set(r.fumbles.map((f) => f.type));
  for (const t of ["paper_hands", "round_trip", "bag_holder"]) assert.ok(types.has(t), "demo shows " + t);
  for (const f of r.fumbles) {
    if (f.type === "paper_hands") {
      const { soldAt, peakAfter, missed } = f.paperHands;
      assert.ok(peakAfter.t > soldAt.t && peakAfter.price > soldAt.price);
      assert.ok(Math.abs(soldAt.amt * (peakAfter.price - soldAt.price) - missed) < 1e-6 * missed, "missed matches the sell shown");
    } else {
      assert.ok(f.peak && f.peak.pnl > f.finalPnl);
      assert.ok(f.fumbleUsd >= 0.25 * f.peak.pnl, "round trip gave back a real share of the peak");
      assert.ok(f.fumbleUsd <= f.peak.pnl + 1e-9, "a round trip never counts more than the peak gain");
    }
  }
  for (const x of [...r.best, ...r.fumbles]) finiteDeep(x, x.symbol);
});

// ---------- wicks ----------
test("paper hands and peak use closes, not wicks", async () => {
  const A = "WickTok1111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  const cs = series(t0, () => 1);
  cs[60][2] = 1000; // one absurd wick after the sell, close stays 1
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0 + 100, A, 100, 1), sell(t0 + 2 * DAY, A, 100, 1)], candles: { [A]: cs }, meta: { [A]: 1 } }), now: NOW });
  assert.equal(r.fumbles.length, 0, "a wick is not a fumble");
  assert.equal(r.summary.leftOnTable, 0);
});

// ---------- paper hands shows the sell it measured ----------
test("paper hands: soldAt is the sell that produced `missed`", async () => {
  const A = "PaperTok111111111111111111111111111111111111";
  const t0 = NOW - 30 * DAY;
  const cs = series(t0, (t) => (t < NOW - 5 * DAY ? 1 : 2));
  const trades = [buy(t0 + 100, A, 200, 1), sell(t0 + DAY, A, 10, 1), sell(t0 + 2 * DAY, A, 100, 1.5, 150)];
  const r = await analyze(WALLET, { get: fakeGet({ trades, candles: { [A]: cs }, meta: { [A]: 2 } }), now: NOW });
  const f = r.fumbles.find((x) => x.address === A);
  assert.equal(f.type, "paper_hands");
  assert.equal(f.paperHands.missed, 50);
  assert.equal(f.paperHands.soldAt.amt, 100);
  assert.equal(f.paperHands.soldAt.price, 1.5);
});

// ---------- ordering ----------
test("buy and sell in the same second (API order newest first) closes the position", async () => {
  const A = "SameSec11111111111111111111111111111111111111";
  const t0 = NOW - 10 * DAY;
  const get = fakeGet({ candles: { [A]: series(t0 - DAY, () => 1) }, meta: { [A]: 1 }, raw: {} });
  const trades = [sell(t0, A, 100, 1.2, 120), buy(t0, A, 100, 1)]; // newest first, same timestamp
  const g = fakeGet({ trades, candles: { [A]: series(t0 - DAY, () => 1) }, meta: { [A]: 1 } });
  const r = await analyze(WALLET, { get: g, now: NOW });
  const b = r.best.find((x) => x.address === A);
  assert.ok(b, "is a best trade");
  assert.equal(b.stillHolding, false);
  assert.equal(b.heldAmt, 0);
  assert.ok(Math.abs(b.finalPnl - 20) < 1e-9);
  void get;
});

test("dust left by rounding is not 'still holding'", async () => {
  const A = "DustTok1111111111111111111111111111111111111";
  const t0 = NOW - 10 * DAY;
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0, A, 1e9, 1e-6), sell(t0 + DAY, A, 999999999.5, 2e-6)], candles: { [A]: series(t0 - DAY, () => 2e-6) }, meta: { [A]: 2e-6 } }), now: NOW });
  const b = r.best.find((x) => x.address === A);
  assert.equal(b.stillHolding, false);
  assert.equal(b.heldAmt, 0);
});

test("missing candles at the start don't apply later trades to an earlier close", async () => {
  const A = "GapTok11111111111111111111111111111111111111";
  const t0 = NOW - 30 * DAY;
  // OHLCV skips empty candles: t0, then a gap of 10, then a 5.0 close, then 1.0 every 4h
  const cs = [[t0, 1, 1, 1, 1], [t0 + 10 * H4, 5, 5, 5, 5], ...series(t0 + 11 * H4, () => 1)];
  // a tiny buy, then the real buy 5 candles AFTER the 5.0 close, at 1.0
  const trades = [buy(t0 + 1, A, 1, 1), buy(t0 + 15 * H4, A, 1000, 1)];
  const r = await analyze(WALLET, { get: fakeGet({ trades, candles: { [A]: cs }, meta: { [A]: 1 } }), now: NOW });
  assert.equal(r.fumbles.length, 0, "no fake peak from the stale 5.0 close");
});

test("candles after now are ignored", async () => {
  const A = "FutTok11111111111111111111111111111111111111";
  const t0 = NOW - 10 * DAY;
  const cs = [...series(t0, () => 1), [NOW + 3 * H4, 50, 50, 50, 50]];
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0 + 10, A, 100, 1), sell(t0 + DAY, A, 100, 1)], candles: { [A]: cs }, meta: { [A]: 1 } }), now: NOW });
  assert.equal(r.fumbles.length, 0);
  for (const x of r.best) assert.ok(x.chart.every((c) => c.t <= NOW));
});

// ---------- broken USD values ----------
test("leg whose amount*price disagrees wildly with volume_in_usd is skipped (raw EVM amounts)", async () => {
  const A = "0x00000000000000000000000000000000000000aa";
  const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
  const t0 = NOW - 20 * DAY;
  const trades = [
    tr(t0, WETH, A, 0.05, "100000000000000000000000", 2000, 0.001, 100), // 1e23 "tokens" * 0.001 = 1e20 USD vs 100 USD
    tr(t0 + DAY, A, WETH, "100000000000000000000000", 0.05, 0.001, 2000, 100),
  ];
  const r = await analyze(EVM_WALLET, { get: fakeGet({ trades, pnl: [{ network: "eth", address: A, total_buy_count: 1, total_sell_count: 1 }], candles: { [A]: series(t0, (t) => (t > t0 + 5 * DAY ? 0.01 : 0.001)) }, meta: { [A]: 0.01 } }), now: NOW });
  finiteDeep(r.summary);
  assert.ok(r.summary.leftOnTable < 1e6, "no absurd left-on-table: " + r.summary.leftOnTable);
});

test("price slippage vs volume does not create a fake peak right after a buy", async () => {
  const A = "SlipTok1111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  // paid $100 for 1000 tokens but price_to_in_usd says 0.13 (would value the bag at $130 at once)
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0 + 10, A, 1000, 0.13, 100)], candles: { [A]: series(t0, () => 0.1) }, meta: { [A]: 0.1 } }), now: NOW });
  assert.equal(r.fumbles.length, 0, "never was green");
});

test("token price ~0 with real volume is skipped, not an absurd position", async () => {
  const A = "ZeroTok1111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0, A, 1000, 1e-15, 100), sell(t0 + DAY, A, 1000, 1, 1000)], candles: { [A]: series(t0, () => 1) }, meta: { [A]: 1 } }), now: NOW });
  assert.ok(!r.best.some((x) => x.address === A && x.finalPnl > 500), "no +$1000 from a $0 cost basis");
});

// ---------- quotes ----------
test("wrapped natives / stables / native placeholders are not ranked, any case", async () => {
  const t0 = NOW - 20 * DAY;
  const WBNB = "0xBB4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
  const BUSD = "0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56";
  const POL = "0x0000000000000000000000000000000000001010";
  const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
  const trades = [
    { ...tr(t0, BUSD, WBNB, 600, 1, 1, 600, 600), network: undefined },
    tr(t0 + 10, NATIVE, BUSD, 1, 600, 600, 1, 600),
  ];
  const g = fakeGet({ trades, pnl: [{ network: "bsc", address: WBNB, total_buy_count: 1, total_sell_count: 0 }] });
  const r = await analyze(EVM_WALLET, { get: g, now: NOW });
  assert.equal(r.summary.tokens, 0);
  const g2 = fakeGet({ trades: [tr(t0, POL, "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", 100, 50, 0.5, 1, 50)], pnl: [{ network: "polygon_pos", address: POL, total_buy_count: 0, total_sell_count: 1 }] });
  const r2 = await analyze(EVM_WALLET, { get: g2, now: NOW });
  assert.equal(r2.summary.tokens, 0, "native POL (0x…1010) is a quote");
});

// ---------- airdrops / outside tokens ----------
test("sell-only token with no known cost (airdrop/spam) is never a best trade nor counted in win rate", async () => {
  const A = "Airdrop111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  const r = await analyze(WALLET, { get: fakeGet({ trades: [sell(t0, A, 1e6, 0.01, 10000)], candles: { [A]: series(t0, () => 0.01) }, meta: { [A]: 0.01 } }), now: NOW });
  assert.equal(r.best.length, 0);
  assert.equal(r.summary.winRate, null);
  assert.equal(r.summary.realized, 0);
});

test("dust buy + big sale of outside tokens is not a best trade", async () => {
  const A = "Outside11111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  // bought $1 worth, then sold 1M tokens that came from a transfer at 10x the buy price
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0, A, 1000, 0.001), sell(t0 + DAY, A, 1001000, 0.01, 10010)], candles: { [A]: series(t0, () => 0.01) }, meta: { [A]: 0.01 } }), now: NOW });
  assert.ok(!r.best.some((x) => x.address === A), "guessed cost basis should not make a headline win");
});

// ---------- best vs fumbles ----------
test("a closed win that kept most of its peak is not a round trip", async () => {
  const A = "KeepTok1111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  const cs = series(t0, (t) => (t < t0 + 3 * DAY ? 1 : t < t0 + 5 * DAY ? 10 : 9.5));
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0 + 10, A, 100, 1), sell(t0 + 6 * DAY, A, 100, 9.5)], candles: { [A]: cs }, meta: { [A]: 9.5 } }), now: NOW });
  assert.ok(r.best.some((x) => x.address === A));
  assert.ok(!r.fumbles.some((x) => x.address === A && x.type === "round_trip"), "kept 94% of the peak");
});

test("a real round trip is still a fumble", async () => {
  const A = "RTTok111111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  const cs = series(t0, (t) => (t < t0 + 3 * DAY ? 1 : t < t0 + 5 * DAY ? 10 : 0.5));
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0 + 10, A, 100, 1)], candles: { [A]: cs }, meta: { [A]: 0.5 } }), now: NOW });
  const f = r.fumbles.find((x) => x.address === A);
  assert.equal(f.type, "bag_holder");
  assert.equal(f.fumbleUsd, 900); // gave back the +$900 peak; the last -$50 is a plain loss, not a fumble
});

// ---------- bad data never throws ----------
test("garbage API data does not throw and gives finite numbers", async () => {
  const A = "JunkTok1111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  const trades = [
    buy(t0, A, 100, 1),
    { ...buy(t0 + 5, A, 100, 1), block_timestamp: "not a date" },
    { ...buy(t0 + 6, A, "abc", 1) },
    { ...sell(t0 + DAY, A, 50, "NaN", "x") },
    { ...sell(t0 + DAY, A, -50, 1, -50) },
    { tx_hash: "empty" },
  ];
  const variants = [
    fakeGet({ trades, candles: { [A]: [[t0, "x", null, 1, "abc"], [t0 + H4, 1, 1, 1, 1], null, "junk"] }, meta: { [A]: "abc" }, pnl: [null, { network: "solana" }, { network: "solana", address: A, total_buy_count: "1", total_sell_count: "0", average_buy_price_usd: "zz" }] }),
    fakeGet({ trades, raw: { pnl: { data: { attributes: { token_stats: { not: "an array" } } } }, multi: { data: { not: "an array" } }, ohlcv: { data: { attributes: { ohlcv_list: "nope" } } } } }),
    fakeGet({ raw: { trades: { data: [null, { attributes: null }, {}] }, pnl: null } }),
    fakeGet({ raw: { trades: { data: "nope" }, pnl: "nope" } }),
    fakeGet({ raw: { any: async () => null } }),
    fakeGet({ raw: { any: async () => ({}) } }),
  ];
  for (const [i, get] of variants.entries()) {
    const r = await analyze(WALLET, { get, now: NOW });
    finiteDeep(r.summary, `variant ${i} summary`);
    for (const x of [...r.best, ...r.fumbles]) finiteDeep(x, `variant ${i} ${x.symbol}`);
  }
});

test("empty wallet", async () => {
  const r = await analyze(WALLET, { get: fakeGet(), now: NOW });
  assert.deepEqual([r.best.length, r.fumbles.length, r.summary.tokens, r.summary.winRate], [0, 0, 0, null]);
});

test("no name/symbol from the API falls back to the address", async () => {
  const A = "NoMeta111111111111111111111111111111111111";
  const t0 = NOW - 20 * DAY;
  const r = await analyze(WALLET, { get: fakeGet({ trades: [buy(t0, A, 100, 1), sell(t0 + DAY, A, 100, 2)], candles: { [A]: series(t0, () => 2) } }), now: NOW });
  const b = r.best[0];
  assert.equal(b.symbol, "NoMe");
  assert.equal(b.name, "NoMe");
  assert.equal(b.image, null);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + String(e.stack || e).split("\n").slice(0, 3).join("\n     ")); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
