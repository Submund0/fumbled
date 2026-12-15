# Fumbled

**Your best trades. Your biggest fumbles.**

- **Live app:** https://fumbled-omega.vercel.app
- **Repo:** https://github.com/Submund0/fumbled
- **Demo video (1:48):** https://youtu.be/uKrzLNl33SM
- **Track:** Analytics, Data & Media (Long Tail hackathon, CoinGecko API × Superteam, Solana)

Fumbled is a wallet analytics tool. Paste a Solana wallet (EVM works too) and it replays every swap against the real price chart. It shows the trades you won, the ones you sold too early, and the ones you rode all the way back down. Each trade becomes an animated replay card you can download as a PNG and post.

![Home](docs/home.png)
![Results](docs/results.png)
![Replay cards](docs/replay-cards.png)

## Try it in one minute

1. Open https://fumbled-omega.vercel.app
2. Click **Try a demo wallet**. It loads instantly with scripted demo data (labeled "Demo data" in the UI), so you can see every card type.
3. Click any trade in **Best trades** or **Biggest fumbles** to play its replay card. Download it or share it on X.
4. Now paste a real Solana wallet address (or connect Phantom) and click **Autopsy**. Pick a period: all time, 1 year, 180, 90 or 30 days.

A real wallet takes about 10 to 60 seconds, because Fumbled pages through every swap and fetches a price chart for each of its top tokens. The page shows what it is doing and a timer while it works. Nothing is signed and no transaction is sent.

## Chains

- **Solana**: base58 addresses.
- **EVM**: any `0x…` address. Fumbled asks CoinGecko's wallet PnL endpoint which chains the wallet traded on (Ethereum, Base, BNB Chain, Arbitrum, Polygon, Optimism, Avalanche), then scans only those.

## What it finds

| Label | What happened | How it's measured |
|---|---|---|
| **Best trade** | You made money | Realized + unrealized PnL per token |
| **Paper hands** | You sold, then it ran | For each sell: tokens sold × (highest candle close after the sell − your sell price). Only counts if the price later closed 10%+ above your sell; the biggest single sell is used |
| **Round trip** | You were green and gave it back | Peak PnL while in the trade − final PnL, capped at the peak gain (only if the trade was meaningfully green and gave back at least 25% of the peak) |
| **Bag holder** | Same as round trip, but you're still holding | Peak PnL − PnL at today's price, capped at the peak gain |

"Left on the table" is the sum of every fumble. These labels and scores are Fumbled's own math, not CoinGecko fields, and none of it is financial advice.

## Setup

You need Node 18 or newer. There's nothing to install.

```bash
cp env.example .env        # Windows: copy env.example .env
# put your key in .env: COINGECKO_API_KEY=...
node server.mjs            # http://localhost:3000
```

With no key, the app still runs and the **Try a demo wallet** button works on scripted demo data, labeled as such in the UI.

### Deploy on Vercel

Import the repo in Vercel and add `COINGECKO_API_KEY` as an environment variable. `public/` is served as the site and `api/analyze.js` runs the analysis as a serverless function. No build step.

### Limits (honest version)

- The live app runs on Vercel. The analysis is one serverless function with a **60-second limit** (`maxDuration: 60`).
- Very active wallets (thousands of swaps over years) need many API calls and can hit that limit. If that happens, the page says so: pick a shorter period (90 or 30 days) and try again. The server keeps CoinGecko responses in memory for 5 minutes, which only helps if the retry lands on the same warm instance.
- If the server reports a partial result, the page shows a "Partial result" notice with the reason.
- Only the top tokens (by volume and by PnL) get a price chart, to keep API calls down. Fumbles are only scored for charted tokens.
- The API is public, so each IP can start at most 8 new live analyses per 10 minutes (the demo and cached results don't count). It's an in-memory limit per serverless instance, there to stop a script from draining the CoinGecko credits.

## How CoinGecko API is used

All market and wallet data comes from the CoinGecko API (Analyst plan), called server-side so the key never reaches the browser:

| Endpoint | Used for |
|---|---|
| `/onchain/networks/{network}/wallets/{address}/trades` | The wallet's full swap history, walked back in 30-day windows with cursor pagination. `pool_dex` shows which DEX each trade ran on (Raydium, Orca, Meteora, PumpSwap…) |
| `/onchain/wallets/{address}/pnl?networks=…` | All-time realized PnL and average buy price for tokens bought before the selected window |
| `/onchain/networks/{network}/tokens/{address}/ohlcv/{timeframe}` | Candles for each token to find the peak while you held it and the highest close after you sold, and to draw the replay |
| `/onchain/networks/{network}/tokens/multi/{addresses}` | Token names, logos and current price |

Trades CoinGecko flags as `is_anomalous` are skipped. "Data by CoinGecko API" is shown in the page header, in the footer and on every replay card.

In short: CoinGecko gives Fumbled the raw trades, the token prices and the candles. Fumbled rebuilds each position from those trades, replays it candle by candle, and scores it. The scores are Fumbled's own math.

## How Solana is used

- Solana is the main chain: Fumbled reads a wallet's swaps on Solana DEXs (Raydium, Orca, Meteora, PumpSwap and others, from CoinGecko's `pool_dex`), plus Solana token prices and candles from CoinGecko's onchain (GeckoTerminal) data.
- SOL, wrapped SOL, USDC and USDT are treated as the money you trade *with*, so their own price moves are not counted as wins or losses.
- **Connect Phantom** uses the injected Solana wallet (Phantom, Solflare, Backpack) only to read your public address. No signing, no transactions.
- EVM wallets (0x…) also work, through the same CoinGecko endpoints, on Ethereum, Base, BNB Chain, Arbitrum, Polygon, Optimism and Avalanche.

## Project layout

```
server.mjs          local server: static files + /api/analyze (keeps the API key server-side)
lib/cg.mjs          CoinGecko client with caching and 429 retries
lib/analyze.mjs     trades → positions → best trades and fumbles
lib/demo.mjs        demo wallet served in the same shape as the API
public/             the app (no build step): index.html, app.js, card.js, format.js, style.css
```

## Roadmap

- "Hall of Shame" leaderboard of the biggest public fumbles
- Animated card export (MP4/GIF)
- Per-trade replays split by entry and exit, not only per token

## Notes on the math

- Peaks use candle **closes**, not highs. In thin pools a single wick can print a price nobody could have sold at, so highs would inflate "left on the table".
- Price moves of the coins you trade *with* (SOL, ETH, BNB, wrapped versions, stablecoins) aren't counted: Fumbled measures your token picks, not the market.
- If a wallet sells more of a token than its trades ever bought (the rest came by transfer or from older history), the extra is priced at the wallet's own average buy price. CoinGecko's PnL endpoint treats it as free, so its number can be higher; the app shows CoinGecko's figure next to Fumbled's.
