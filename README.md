# Fumbled

**Your best trades. Your biggest fumbles.**

Paste a Solana or EVM wallet (or connect Phantom / MetaMask) and Fumbled replays every swap against the real chart. It shows the trades you won, the ones you sold too early, and the ones you rode all the way back down. Every trade turns into an animated replay card you can download and post.

Built for **Long Tail**, the CoinGecko API × Superteam hackathon on Solana (Consumer Apps track).

![Home](docs/home.png)
![Results](docs/results.png)
![Replay cards](docs/replay-cards.png)

## Chains

- **Solana**: base58 addresses.
- **EVM**: any `0x…` address. Fumbled asks CoinGecko's wallet PnL endpoint which chains the wallet traded on (Ethereum, Base, BNB Chain, Arbitrum, Polygon, Optimism, Avalanche), then scans only those.

## What it finds

| Label | What happened | How it's measured |
|---|---|---|
| **Best trade** | You made money | Realized + unrealized PnL per token |
| **Paper hands** | You sold, then it ran | For each sell: tokens sold × (highest candle close after the sell − your sell price) |
| **Round trip** | You were green and gave it back | Peak PnL while in the trade − final PnL (only if the trade was meaningfully green) |
| **Bag holder** | Same as round trip, but you're still holding | Peak PnL − PnL at today's price |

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

## How CoinGecko API is used

All market and wallet data comes from the CoinGecko API (Analyst plan), called server-side so the key never reaches the browser:

| Endpoint | Used for |
|---|---|
| `/onchain/networks/{network}/wallets/{address}/trades` | The wallet's full swap history, walked back in 30-day windows with cursor pagination. `pool_dex` shows which DEX each trade ran on (Raydium, Orca, Meteora, PumpSwap…) |
| `/onchain/wallets/{address}/pnl?networks=…` | All-time realized PnL and average buy price for tokens bought before the selected window |
| `/onchain/networks/{network}/tokens/{address}/ohlcv/{timeframe}` | Candles for each token to find the peak while you held it and the highest close after you sold, and to draw the replay |
| `/onchain/networks/{network}/tokens/multi/{addresses}` | Token names, logos and current price |

Trades CoinGecko flags as `is_anomalous` are skipped. "Data by CoinGecko API" is shown on the page and on every card.

## How Solana is used

- Everything analyzed is Solana onchain data: swaps on Solana DEXs, Solana token prices and pools, including tokenized stocks like xStocks.
- **Connect wallet** uses the injected Solana wallet (Phantom, Solflare, Backpack) to read your address. No signing, no transactions.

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
