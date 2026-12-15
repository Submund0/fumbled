// Vercel serverless function: same handler as the local server.
import { handleAnalyze } from "../lib/handler.mjs";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  // Vercel puts the client IP first in x-forwarded-for (and in x-real-ip).
  const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  await handleAnalyze(res, new URL(req.url, "http://localhost"), req.method, ip);
}
