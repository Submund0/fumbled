// Vercel serverless function: CoinGecko credits used this month.
import { handleUsage } from "../lib/handler.mjs";

export default async function handler(req, res) {
  await handleUsage(res);
}
