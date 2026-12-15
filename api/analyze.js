// Vercel serverless function: same handler as the local server.
import { handleAnalyze } from "../lib/handler.mjs";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  await handleAnalyze(res, new URL(req.url, "http://localhost"), req.method);
}
