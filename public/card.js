// Draws the shareable replay card on a 1080x1350 canvas.
import { usd, price, shortAddr, LABELS, dexName } from "./format.js";

const W = 1080, H = 1350;
const C = { bg: "#0c0b14", panel: "#15122a", line: "#2a2640", text: "#f1eefc", muted: "#8d87a8", accent: "#7c5cff", win: "#2ee59d", loss: "#ff4d6d", warn: "#ffb547" };
const CHART = { x: 70, y: 330, w: 860, h: 520 };

/** Pre-computes running PnL along the chart so the replay can show it live. */
export function prepare(trade) {
  const candles = trade.chart.length ? trade.chart : trade.events.map((e) => ({ t: e.t, o: e.price, h: e.price, l: e.price, c: e.price }));
  const events = trade.events.map((e) => ({ ...e, amt: e.usd / e.price }));
  let held = 0, cost = 0, realized = 0, ei = 0;
  const running = candles.map((c, i) => {
    const next = candles[i + 1]?.t ?? Infinity;
    while (ei < events.length && events[ei].t < next) {
      const e = events[ei++];
      if (e.side === "buy") { held += e.amt; cost += e.usd; }
      else {
        const amt = Math.min(e.amt, held || e.amt);
        const avg = held > 0 ? cost / held : e.price;
        realized += e.usd * (amt / e.amt) - avg * amt;
        if (held > 0) { cost -= avg * amt; held = Math.max(0, held - amt); if (held < 1e-12) cost = 0; }
      }
    }
    return realized + held * c.c - cost;
  });
  const lo = Math.min(...candles.map((c) => c.l), ...events.map((e) => e.price));
  const hi = Math.max(...candles.map((c) => c.h), ...events.map((e) => e.price));
  return { candles, events, running, lo: lo * 0.92, hi: hi * 1.08, t0: candles[0].t, t1: candles.at(-1).t };
}

export function drawCard(ctx, trade, prep, progress, wallet, mode) {
  const { candles, events, running } = prep;
  const n = Math.max(1, Math.round(candles.length * progress));
  const done = progress >= 1;

  // background
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "#14102a"); g.addColorStop(1, C.bg);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.85, 0, 0, W * 0.85, 0, 700);
  glow.addColorStop(0, mode === "best" ? "rgba(46,229,157,0.16)" : "rgba(255,77,109,0.16)");
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);

  // header
  ctx.fillStyle = C.text; ctx.font = "700 46px 'Space Grotesk', system-ui, sans-serif"; ctx.textBaseline = "alphabetic";
  ctx.fillText("fumbled", 70, 110);
  const lw = ctx.measureText("fumbled").width;
  ctx.fillStyle = C.loss; ctx.fillText(".", 70 + lw, 110);
  ctx.fillStyle = C.muted; ctx.font = "500 28px 'JetBrains Mono', ui-monospace, monospace"; ctx.textAlign = "right";
  ctx.fillText(shortAddr(wallet), W - 70, 106); ctx.textAlign = "left";

  // token row
  const label = mode === "best" ? "BEST TRADE" : LABELS[trade.type]?.toUpperCase() || "FUMBLE";
  ctx.fillStyle = C.panel; roundRect(ctx, 70, 160, 120, 120, 60); ctx.fill();
  if (trade._img?.complete && trade._img.naturalWidth) {
    ctx.save(); roundRect(ctx, 70, 160, 120, 120, 60); ctx.clip(); ctx.drawImage(trade._img, 70, 160, 120, 120); ctx.restore();
  } else {
    ctx.fillStyle = C.text; ctx.font = "700 40px 'Space Grotesk', system-ui, sans-serif"; ctx.textAlign = "center";
    ctx.fillText(trade.symbol.slice(0, 3), 130, 234); ctx.textAlign = "left";
  }
  ctx.fillStyle = C.text; ctx.font = "700 56px 'Space Grotesk', system-ui, sans-serif"; ctx.fillText(trade.symbol, 220, 220);
  ctx.fillStyle = C.muted; ctx.font = "500 28px 'Space Grotesk', system-ui, sans-serif";
  const chainName = trade.network && trade.network !== "solana" ? ` · ${trade.networkName}` : "";
  const dex = (trade.dexes?.length ? ` · on ${dexName(trade.dexes[0])}` : "") + chainName;
  ctx.fillText(trim(trade.name, 30 - dex.length) + dex, 220, 262);
  const pillColor = mode === "best" ? C.win : C.loss;
  ctx.font = "700 24px 'JetBrains Mono', ui-monospace, monospace";
  const pw = ctx.measureText(label).width + 40;
  ctx.fillStyle = hexA(pillColor, 0.14); roundRect(ctx, W - 70 - pw, 196, pw, 52, 26); ctx.fill();
  ctx.strokeStyle = hexA(pillColor, 0.5); ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = pillColor; ctx.fillText(label, W - 70 - pw + 20, 231);

  // chart (log scale, fixed range so it doesn't jump while replaying)
  const lx = Math.log(prep.lo), hx = Math.log(prep.hi);
  const X = (t) => CHART.x + ((t - prep.t0) / Math.max(1, prep.t1 - prep.t0)) * CHART.w;
  const Y = (p) => CHART.y + CHART.h - ((Math.log(Math.max(p, 1e-18)) - lx) / (hx - lx || 1)) * CHART.h;
  const cw = Math.max(2, (CHART.w / candles.length) * 0.62);

  ctx.strokeStyle = C.line; ctx.lineWidth = 1; ctx.setLineDash([4, 10]);
  for (let i = 0; i <= 4; i++) { const y = CHART.y + (CHART.h / 4) * i; ctx.beginPath(); ctx.moveTo(CHART.x, y); ctx.lineTo(CHART.x + CHART.w, y); ctx.stroke(); }
  ctx.setLineDash([]);

  for (let i = 0; i < n; i++) {
    const c = candles[i], up = c.c >= c.o, col = up ? C.win : C.loss, x = X(c.t);
    ctx.strokeStyle = col; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, Y(c.h)); ctx.lineTo(x, Y(c.l)); ctx.stroke();
    const y1 = Y(Math.max(c.o, c.c)), y2 = Y(Math.min(c.o, c.c));
    ctx.fillStyle = col; ctx.fillRect(x - cw / 2, y1, cw, Math.max(2, y2 - y1));
  }
  const tNow = candles[n - 1].t;

  // last price line + tag
  const last = candles[n - 1].c, ly = Y(last);
  ctx.strokeStyle = hexA(C.muted, 0.6); ctx.setLineDash([3, 6]); ctx.beginPath(); ctx.moveTo(CHART.x, ly); ctx.lineTo(CHART.x + CHART.w, ly); ctx.stroke(); ctx.setLineDash([]);
  ctx.font = "700 22px 'JetBrains Mono', ui-monospace, monospace";
  const tag = price(last), tw = ctx.measureText(tag).width + 20;
  ctx.fillStyle = running[n - 1] >= 0 ? C.win : C.loss;
  roundRect(ctx, W - 70 - tw + 10, ly - 18, tw, 36, 8); ctx.fill();
  ctx.fillStyle = "#0c0b14"; ctx.fillText(tag, W - 70 - tw + 20, ly + 8);

  // the "what could have been" marker
  const peak = mode !== "best" && trade.type === "paper_hands" ? trade.paperHands?.peakAfter : trade.peak;
  if (peak && peak.t <= tNow && mode !== "best") {
    const px = X(peak.t), py = Y(peak.price);
    ctx.strokeStyle = C.warn; ctx.lineWidth = 2; ctx.setLineDash([6, 6]);
    ctx.beginPath(); ctx.arc(px, py, 22, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = C.warn; ctx.font = "700 22px 'JetBrains Mono', ui-monospace, monospace";
    const pt = trade.type === "paper_hands" ? `top ${price(peak.price)}` : `peak ${usd(peak.pnl, true)}`;
    const ptw = ctx.measureText(pt).width;
    ctx.fillText(pt, Math.min(Math.max(CHART.x, px - ptw / 2), CHART.x + CHART.w - ptw), Math.max(CHART.y - 10, py - 42));
  }

  // buys / sells
  for (const e of events) {
    if (e.t > tNow + 1) continue;
    const x = X(Math.max(e.t, prep.t0)), y = Y(e.price), buy = e.side === "buy";
    ctx.fillStyle = buy ? C.win : C.loss; ctx.strokeStyle = "#0c0b14"; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(x, y, 20, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#0c0b14"; ctx.font = "700 22px 'Space Grotesk', system-ui, sans-serif"; ctx.textAlign = "center";
    ctx.fillText(buy ? "B" : "S", x, y + 8); ctx.textAlign = "left";
  }

  // dates
  // dates (with the year when the chart spans more than one), and what the axis is
  const withYear = new Date(prep.t0 * 1000).getUTCFullYear() !== new Date(prep.t1 * 1000).getUTCFullYear();
  ctx.fillStyle = C.muted; ctx.font = "500 22px 'JetBrains Mono', ui-monospace, monospace";
  ctx.fillText(date(prep.t0, withYear), CHART.x, CHART.y + CHART.h + 44);
  ctx.textAlign = "right"; ctx.fillText(date(prep.t1, withYear), CHART.x + CHART.w, CHART.y + CHART.h + 44);
  ctx.textAlign = "center"; ctx.fillText("token price, USD (log scale)", CHART.x + CHART.w / 2, CHART.y + CHART.h + 44); ctx.textAlign = "left";

  // bottom panel
  const by = 930;
  ctx.fillStyle = C.panel; roundRect(ctx, 70, by, W - 140, 290, 28); ctx.fill();
  ctx.strokeStyle = C.line; ctx.lineWidth = 2; ctx.stroke();

  const runningPnl = running[n - 1];
  let big, bigColor, sub1, sub2;
  if (!done) {
    big = usd(runningPnl, true); bigColor = runningPnl >= 0 ? C.win : C.loss;
    sub1 = "PnL so far, replaying…"; sub2 = "";
  } else if (mode === "best") {
    big = usd(trade.finalPnl, true); bigColor = C.win;
    sub1 = trade.roi != null ? `${pct(trade.roi)} on ${usd(trade.boughtUsd)}` : "";
    sub2 = trade.stillHolding ? "still holding" : `in ${usd(trade.boughtUsd)}  ·  out ${usd(trade.soldUsd)}`;
  } else if (trade.type === "paper_hands") {
    big = `-${usd(trade.fumbleUsd)}`; bigColor = C.loss;
    sub1 = `Sold at ${price(trade.paperHands.soldAt.price)}. It ran to ${price(trade.paperHands.peakAfter.price)}.`;
    sub2 = `left on the table · your actual PnL ${usd(trade.finalPnl, true)}`;
  } else {
    big = `-${usd(trade.fumbleUsd)}`; bigColor = C.loss;
    sub1 = `Was up ${usd(trade.peak?.pnl ?? 0, true)}. Ended at ${usd(trade.finalPnl, true)}.`;
    sub2 = trade.type === "bag_holder" ? "given back, and still holding the bag" : "given back on the way down";
  }
  ctx.fillStyle = bigColor; ctx.font = "700 112px 'JetBrains Mono', ui-monospace, monospace";
  fitText(ctx, big, 110, by + 140, W - 220, 112, "'JetBrains Mono', ui-monospace, monospace", 700);
  ctx.fillStyle = C.text; ctx.font = "500 32px 'Space Grotesk', system-ui, sans-serif"; ctx.fillText(trim(sub1, 52), 110, by + 200);
  ctx.fillStyle = C.muted; ctx.font = "500 28px 'Space Grotesk', system-ui, sans-serif"; ctx.fillText(sub2, 110, by + 248);

  // footer
  ctx.fillStyle = C.muted; ctx.font = "500 24px 'Space Grotesk', system-ui, sans-serif";
  ctx.fillText("Data by CoinGecko API", 70, H - 60);
  ctx.textAlign = "right"; ctx.fillText(`${trade.network && trade.network !== "solana" ? trade.networkName : "Solana"} · fumbled`, W - 70, H - 60); ctx.textAlign = "left";
}

function fitText(ctx, text, x, y, maxW, size, family, weight) {
  let s = size;
  ctx.font = `${weight} ${s}px ${family}`;
  while (ctx.measureText(text).width > maxW && s > 40) { s -= 4; ctx.font = `${weight} ${s}px ${family}`; }
  ctx.fillText(text, x, y);
}
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; }
function trim(s, n) { return s && s.length > n ? s.slice(0, n - 1) + "…" : s || ""; }
function date(t, year = false) { return new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }); }
function pct(x) { return `${x >= 0 ? "+" : ""}${(x * 100).toFixed(x * 100 >= 1000 ? 0 : 1)}%`; }
