// Local preview: node scripts/serve.mjs [port]
// Serves public/ like Vercel (clean URLs) and runs the admin API against data/overrides.json.
// Admin password: ADMIN_PASSWORD env var, or "admin" locally. Saving rebuilds the data offline;
// "Pull scores now" (and /api/refresh?key=local) rebuilds with fresh downloads.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { handle, handleRefresh, fileStore } from "../api/_overrides.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const root = path.join(ROOT, "public");
const port = Number(process.argv[2] ?? 3000);
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
process.env.ADMIN_PASSWORD ??= "admin";
process.env.CRON_SECRET ??= "local";

let build = { status: "none" };
function rebuild(online = false) {
  build = { status: "in_progress", created: new Date().toISOString() };
  const args = [path.join(ROOT, "scripts", "build.mjs"), ...(online ? [] : ["--offline"])];
  const p = spawn(process.execPath, args, { stdio: "inherit", env: { NODE_USE_ENV_PROXY: "1", ...process.env } });
  p.on("exit", (code) => { build = { ...build, status: "completed", conclusion: code === 0 ? "success" : "failure" }; });
}
const store = () => fileStore(path.join(ROOT, "data", "overrides.json"), {
  afterWrite: rebuild,
  status: async () => ({ available: true, local: true, ...build }),
  refresh: async () => {
    if (build.status === "in_progress") return { started: false, running: true };
    rebuild(true);
    return { started: true, at: build.created };
  },
});

createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/api/overrides") return handle(req, res, store);
  if (p === "/api/refresh") return handleRefresh(req, res, store);
  if (p.endsWith("/")) p += "index.html";
  let file = path.join(root, p);
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try { await stat(file); } catch { file += ".html"; } // mimic Vercel cleanUrls
  try {
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" }).end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}).listen(port, () => console.log(`http://localhost:${port}  (admin: http://localhost:${port}/admin, password "${process.env.ADMIN_PASSWORD}")`));
