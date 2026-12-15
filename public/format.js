export const LABELS = { paper_hands: "Paper hands", round_trip: "Round trip", bag_holder: "Bag holder" };

export function usd(n, signed = false) {
  if (n == null || !isFinite(n)) return "—";
  const a = Math.abs(n);
  const s = a >= 1e6 ? `$${(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `$${(a / 1e3).toFixed(1)}K` : `$${a.toLocaleString("en-US", { minimumFractionDigits: a < 100 ? 2 : 0, maximumFractionDigits: a < 100 ? 2 : 0 })}`;
  return (n < 0 ? "-" : signed ? "+" : "") + s;
}

export function price(p) {
  if (!p || !isFinite(p)) return "$0";
  if (p >= 1) return `$${p.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  // small prices: show 3 significant digits, compressing leading zeros like $0.0₄123
  const zeros = Math.floor(-Math.log10(p));
  const digits = (p * 10 ** (zeros + 3)).toFixed(0).slice(0, 3);
  if (zeros >= 4) return `$0.0${sub(zeros)}${digits}`;
  return `$${p.toFixed(zeros + 3)}`;
}

const SUBS = "₀₁₂₃₄₅₆₇₈₉";
function sub(n) { return String(n).split("").map((d) => SUBS[d]).join(""); }

export function shortAddr(a) {
  if (!a) return "";
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return `${a.slice(0, 6)}…${a.slice(-4)}`;
  return a.length >= 32 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

const DEX_NAMES = {
  raydium: "Raydium", "raydium-clmm": "Raydium CLMM", "raydium-cp": "Raydium CPMM", orca: "Orca", meteora: "Meteora",
  "meteora-dlmm": "Meteora DLMM", "meteora-damm-v2": "Meteora DAMM", pumpswap: "PumpSwap", "pump-fun": "pump.fun",
  phoenix: "Phoenix", lifinity: "Lifinity", "lifinity-v2": "Lifinity", fluxbeam: "FluxBeam", openbook: "OpenBook",
};
/** CoinGecko's pool_dex id -> a readable name ("raydium-clmm" -> "Raydium CLMM"). */
export function dexName(id) {
  if (!id) return "";
  return DEX_NAMES[id] || id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
