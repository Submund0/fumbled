// CoinGecko credits used this month. Local-only: listed in .vercelignore so it is NOT deployed
// (the page only asks for it on localhost, and server.mjs calls handleUsage directly).
import { handleUsage } from "../lib/handler.mjs";

export default async function handler(req, res) {
  await handleUsage(res);
}
