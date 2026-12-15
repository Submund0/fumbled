import { usd, price, shortAddr, LABELS, dexName } from "./format.js";
import { prepare, drawCard } from "./card.js";

const $ = (s) => document.querySelector(s);
const NETWORKS = { solana: "Solana", eth: "Ethereum", base: "Base", bsc: "BNB Chain", arbitrum: "Arbitrum", polygon_pos: "Polygon", optimism: "Optimism", avax: "Avalanche" };
const state = { data: null, current: null, anim: null };

const STEPS = [
  [0, "Pulling your swaps from CoinGecko…"],
  [6, "Rebuilding every position…"],
  [14, "Fetching price charts for your top tokens…"],
  [26, "Replaying each trade against its chart…"],
  [40, "Still working. Wallets with years of trades take longer…"],
];
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

// ---------- search ----------

$("#form").addEventListener("submit", (e) => { e.preventDefault(); run($("#wallet").value.trim()); });
$("#demo").addEventListener("click", () => { $("#wallet").value = "demo"; run("demo"); });

$("#connect").addEventListener("click", async () => {
  const provider = window.phantom?.solana || window.solflare || window.solana;
  if (!provider) { showError("No Solana wallet found in this browser. Paste an address instead."); return; }
  try {
    const r = await provider.connect({ onlyIfTrusted: false });
    const addr = (r?.publicKey || provider.publicKey).toString();
    $("#wallet").value = addr;
    run(addr);
  } catch { showError("Wallet connection was cancelled."); }
});

$("#connect-evm").addEventListener("click", async () => {
  if (!window.ethereum) { showError("No EVM wallet found in this browser. Paste an address instead."); return; }
  try {
    const [addr] = await window.ethereum.request({ method: "eth_requestAccounts" });
    if (!addr) throw new Error();
    $("#wallet").value = addr;
    run(addr);
  } catch { showError("Wallet connection was cancelled."); }
});

// deep link: /?w=<address>
const fromUrl = new URLSearchParams(location.search).get("w");
if (fromUrl) { $("#wallet").value = fromUrl; run(fromUrl); }

let busy = false;

async function run(wallet) {
  if (busy) return;
  if (!wallet) return showError("Paste a Solana or EVM wallet address first, or try the demo wallet.");
  if (wallet !== "demo" && !SOLANA_ADDRESS.test(wallet) && !EVM_ADDRESS.test(wallet)) {
    return showError("That doesn't look like a Solana address (base58, 32–44 characters) or an EVM address (0x + 40 hex characters).");
  }
  busy = true;
  setBusy(true);
  showError("");
  $("#results").hidden = true;
  $("#loading").hidden = false;
  const t0 = Date.now();
  const tick = () => {
    const sec = Math.floor((Date.now() - t0) / 1000);
    $("#loading-time").textContent = `${sec}s`;
    const step = STEPS.filter(([at]) => sec >= at).at(-1)[1];
    if ($("#loading-text").textContent !== step) $("#loading-text").textContent = step;
  };
  tick();
  const ticker = setInterval(tick, 1000);
  try {
    let r;
    try {
      r = await fetch(`/api/analyze?wallet=${encodeURIComponent(wallet)}&days=${$("#days").value}`);
    } catch {
      throw new Error("Couldn't reach the server. Check your connection and try again.");
    }
    let data = null;
    try { data = await r.json(); } catch { /* not JSON, e.g. a platform timeout page */ }
    if (!r.ok || !data) throw new Error(errorText(r.status, data));
    state.data = data;
    render(data);
    refreshUsage();
    if (wallet !== "demo") history.replaceState(null, "", `?w=${encodeURIComponent(wallet)}`);
  } catch (e) {
    showError(e.message || "Something went wrong. Please try again.");
  } finally {
    clearInterval(ticker);
    $("#loading").hidden = true;
    busy = false;
    setBusy(false);
  }
}

function errorText(status, data) {
  if (data?.error) return data.error;
  if (status === 504 || status === 408) return "This wallet took longer than the server's 60-second limit. Try a shorter period (90 or 30 days), or try again in a minute: some data is cached by then.";
  if (status === 429) return "Too many requests right now. Wait a few seconds and try again.";
  if (status >= 500) return `The server hit an error (HTTP ${status}). Please try again.`;
  return `Request failed (HTTP ${status}).`;
}

function setBusy(on) {
  for (const el of ["#go", "#demo", "#connect", "#connect-evm"]) $(el).disabled = on;
  $("#form").setAttribute("aria-busy", String(on));
}

function showError(msg) { $("#error").textContent = msg; $("#error").hidden = !msg; }

// ---------- results ----------

function render(d) {
  const s = d.summary;
  const chains = (d.networks || ["solana"]).map((n) => NETWORKS[n] || n).join(", ");
  $("#who").textContent = `${d.demo ? "demo wallet" : shortAddr(d.wallet)} · ${chains} · ${d.days === "all" ? "all time" : `last ${d.days} days`} · ${s.trades} swaps · ${s.tokens} tokens`;
  // CoinGecko's own all-time number, for reference: it counts things Fumbled leaves out on purpose
  const ref = $("#cg-ref");
  ref.hidden = d.demo || s.allTimeRealized == null;
  if (!ref.hidden) ref.textContent = `For reference, CoinGecko's own all-time realized PnL for this wallet is ${usd(s.allTimeRealized, true)}. It also counts price moves of ${d.chain === "evm" ? "ETH, BNB" : "SOL"} and stablecoins, and treats tokens that arrived by transfer as free. Fumbled prices those at your average buy price instead.`;
  $("#verdict").innerHTML = verdict(s);
  $("#demo-badge").hidden = !d.demo;
  // Server notes: highlighted when the result is partial, a quiet line otherwise (e.g. "No swaps found…").
  const partial = $("#partial");
  partial.hidden = !d.partial && !d.note;
  partial.classList.toggle("info", !d.partial);
  partial.textContent = d.partial
    ? `Partial result: ${d.note || "not every trade or chart could be loaded in time, so some numbers may be incomplete."}`
    : d.note || "";

  $("#stats").innerHTML = [
    stat("Net PnL", usd(net(s), true), net(s) >= 0 ? "win-t" : "loss-t", "if you sold everything today"),
    stat("Realized", usd(s.realized, true), s.realized >= 0 ? "win-t" : "loss-t", s.winRate == null ? "tokens you already sold" : `tokens you sold · ${Math.round(s.winRate * 100)}% win rate`),
    stat("Open positions", usd(s.unrealized, true), s.unrealized >= 0 ? "win-t" : "loss-t", "bags you still hold, at today's price"),
    stat("Left on the table", usd(s.leftOnTable), "loss-t", "sum of every fumble below"),
  ].join("");

  list("#best", d.best || [], "best", "No winning trades in this period. Brutal.");
  list("#fumbles", d.fumbles || [], "fumble", "No fumbles. Diamond hands, or you just didn't trade.");
  $("#results").hidden = false;
  $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
  $("#verdict").focus({ preventScroll: true });
}

const net = (s) => s.realized + s.unrealized;

// The headline is always the net result (realized + open), never just the realized half.
function verdict(s) {
  if (!s.trades) return "No swaps in this period.";
  const n = net(s);
  const fumbled = s.leftOnTable > 1 ? `, and you fumbled <span class="loss-t">${usd(s.leftOnTable)}</span> on the way` : "";
  if (n >= 0) return `Up <span class="win-t">${usd(n)}</span>${fumbled}.`;
  return `Down <span class="loss-t">${usd(Math.abs(n))}</span>${fumbled}.`;
}

function stat(k, v, cls, sub) {
  return `<div class="stat"><div class="k">${k}</div><div class="v ${cls}">${v}</div><div class="s">${sub}</div></div>`;
}

function list(sel, items, mode, empty) {
  const el = $(sel);
  if (!items.length) { el.innerHTML = `<li class="empty">${empty}</li>`; return; }
  el.innerHTML = "";
  items.forEach((t, i) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "item";
    btn.setAttribute("aria-label", `${t.symbol}: ${mode === "best" ? `profit ${usd(t.finalPnl, true)}` : `${LABELS[t.type]}, fumbled ${usd(t.fumbleUsd)}`}. Open replay card.`);
    const avatar = t.image ? `<img src="${esc(t.image)}" alt="" loading="lazy" />` : esc(t.symbol.slice(0, 3));
    const why = mode === "best"
      ? `${usd(t.boughtUsd)} in${t.stillHolding ? " · still holding" : ` → ${usd(t.soldUsd)} out`}`
      : fumbleWhy(t);
    const amt = mode === "best"
      ? `<span class="win-t">${usd(t.finalPnl, true)}</span><small>${t.roi != null ? `${(t.roi * 100).toFixed(0)}%` : ""}</small>`
      : `<span class="loss-t">-${usd(t.fumbleUsd)}</span><small>fumbled</small>`;
    btn.innerHTML = `<span class="avatar">${avatar}</span>
      <span><span class="sym">${esc(t.symbol)}</span>${mode === "fumble" ? `<span class="pill">${LABELS[t.type]}</span>` : ""}<div class="why">${why}${t.dexes?.length ? ` · <span class="dex">${esc(dexName(t.dexes[0]))}</span>` : ""}${t.network && t.network !== "solana" ? ` · <span class="dex">${esc(t.networkName)}</span>` : ""}</div></span>
      <span class="amt">${amt}</span>`;
    btn.addEventListener("click", () => openReplay(t, mode));
    li.appendChild(btn);
    el.appendChild(li);
  });
}

function fumbleWhy(t) {
  if (t.type === "paper_hands") return `sold at ${price(t.paperHands.soldAt.price)}, it ran to ${price(t.paperHands.peakAfter.price)}`;
  if (t.type === "bag_holder") return `was ${usd(t.peak?.pnl ?? 0, true)}, now ${usd(t.finalPnl, true)}`;
  return `was ${usd(t.peak?.pnl ?? 0, true)}, closed at ${usd(t.finalPnl, true)}`;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- replay card ----------

const canvas = $("#card");
const ctx = canvas.getContext("2d");

function openReplay(trade, mode) {
  state.current = { trade, mode, prep: prepare(trade) };
  if (trade.image && !trade._img) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => { trade._img = null; };
    img.src = trade.image;
    trade._img = img;
  }
  const text = mode === "best"
    ? `${usd(trade.finalPnl, true)} on $${trade.symbol}. My best trade on ${trade.networkName || "Solana"}, replayed on fumbled.`
    : `I fumbled ${usd(trade.fumbleUsd)} on $${trade.symbol} (${LABELS[trade.type].toLowerCase()}). See your own fumbles:`;
  $("#share").href = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(location.origin)}`;
  $("#card").setAttribute("aria-label", `Replay card for ${trade.symbol}: ${mode === "best" ? `best trade, ${usd(trade.finalPnl, true)}` : `${LABELS[trade.type]}, ${usd(trade.fumbleUsd)} fumbled`}`);
  $("#replay").showModal();
  document.fonts.ready.then(play);
}

function play() {
  cancelAnimationFrame(state.anim);
  const { trade, mode, prep } = state.current;
  const wallet = state.data.demo ? "demo wallet" : state.data.wallet;
  const start = performance.now(), dur = 3800;
  const frame = (now) => {
    const p = Math.min(1, (now - start) / dur);
    drawCard(ctx, trade, prep, easeOut(p), wallet, mode);
    if (p < 1) state.anim = requestAnimationFrame(frame);
  };
  state.anim = requestAnimationFrame(frame);
}
const easeOut = (x) => 1 - Math.pow(1 - x, 2);

$("#again").addEventListener("click", play);
$("#close").addEventListener("click", () => $("#replay").close());
$("#replay").addEventListener("click", (e) => { if (e.target === $("#replay")) $("#replay").close(); });
$("#replay").addEventListener("close", () => cancelAnimationFrame(state.anim));
$("#download").addEventListener("click", () => {
  const { trade, mode, prep } = state.current;
  drawCard(ctx, trade, prep, 1, state.data.demo ? "demo wallet" : state.data.wallet, mode);
  canvas.toBlob((b) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = `fumbled-${trade.symbol}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
});

// ---------- API credits (only shown when running locally) ----------

const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

async function refreshUsage() {
  if (!LOCAL) return;
  try {
    const u = await fetch("/api/usage").then((r) => r.json());
    const el = $("#usage");
    if (!u.live) { el.textContent = "API: demo mode (no key)"; el.hidden = false; return; }
    if (u.error || u.used == null) { el.textContent = `API usage ${u.error || "unavailable"}`; el.hidden = false; return; }
    const pct = u.limit ? u.used / u.limit : 0;
    el.textContent = `API: ${u.used.toLocaleString("en-US")} / ${u.limit.toLocaleString("en-US")} credits this month`;
    el.classList.toggle("warn", pct > 0.8);
    el.hidden = false;
  } catch { /* usage is a nice-to-have */ }
}
refreshUsage();
