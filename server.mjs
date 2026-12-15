// Fumbled — local server. No dependencies (Node 18+).
//   node server.mjs   ->  http://localhost:3000
// Serves ./public and answers GET /api/analyze?wallet=<address>&days=<30|60|90|180|365|all>.
// The CoinGecko key stays here on the server and never reaches the browser.
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleAnalyze, handleUsage, json, hasLiveKey } from "./lib/handler.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");

// minimal .env loader
const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const PORT = Number(process.env.PORT || 3000);
// localhost only by default, so your key isn't exposed to your network. Hosts like Render set HOST=0.0.0.0.
const HOST = process.env.HOST || "127.0.0.1";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

async function serveStatic(res, pathname) {
  let file = path.join(PUBLIC, decodeURIComponent(pathname));
  if (!(file === PUBLIC || file.startsWith(PUBLIC + path.sep))) return res.writeHead(404).end();
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
}

http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/analyze") return handleAnalyze(res, url, req.method, req.socket.remoteAddress || "local");
  if (url.pathname === "/api/usage") return handleUsage(res);
  if (url.pathname === "/api/health") return json(res, 200, { ok: true, live: hasLiveKey() });
  return serveStatic(res, url.pathname);
}).listen(PORT, HOST, () => {
  console.log(`Fumbled on http://localhost:${PORT}`);
  console.log(hasLiveKey() ? "CoinGecko API: live (key loaded)" : "CoinGecko API: no key found, demo mode only");
});
