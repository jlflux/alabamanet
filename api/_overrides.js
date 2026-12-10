// Shared logic for the admin API (files starting with "_" are not deployed as their own endpoints).
//
// Everything is a POST with a JSON body { password, action, ... }:
//   login                       check the password
//   load                        -> { overrides, sha }
//   save  { overrides, sha }    commit data/overrides.json -> { sha, commit }
//   status                      latest "Update ratings" workflow run (the rebuild after a save)
//
// Storage is GitHub (Vercel env: ADMIN_PASSWORD, GITHUB_TOKEN, optional GITHUB_REPO / GITHUB_BRANCH),
// or a local file when running scripts/serve.mjs.

import { createHash, timingSafeEqual } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { validateOverrides, emptyOverrides } from "../scripts/lib/overrides.mjs";

const FILE = "data/overrides.json";
const WORKFLOW = "update-data.yml";

const httpError = (status, message) => Object.assign(new Error(message), { status });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const digest = (s) => createHash("sha256").update(String(s)).digest();

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function passwordOk(given) {
  const want = process.env.ADMIN_PASSWORD;
  if (!want) throw httpError(500, "ADMIN_PASSWORD is not set on the server.");
  return typeof given === "string" && timingSafeEqual(digest(given), digest(want));
}

async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body;
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) throw httpError(413, "Request too large");
  }
  return raw ? JSON.parse(raw) : {};
}

export function pretty(overrides) {
  return JSON.stringify(overrides, null, 2) + "\n";
}

export function githubStore() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPO || "jlflux/alabamanet";
  if (!token) throw httpError(500, "GITHUB_TOKEN is not set on the server, so changes can't be saved.");
  const gh = async (path, init = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "anet-admin",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  };
  let branchP;
  const branch = () => (branchP ??= process.env.GITHUB_BRANCH
    ? Promise.resolve(process.env.GITHUB_BRANCH)
    : gh("").then((r) => {
        if (r.status !== 200) throw httpError(502, `GitHub repo ${repo}: ${r.body.message || r.status}`);
        return r.body.default_branch;
      }));
  return {
    async read() {
      const ref = await branch();
      const r = await gh(`/contents/${FILE}?ref=${encodeURIComponent(ref)}`);
      if (r.status === 404) return { overrides: emptyOverrides(), sha: null };
      if (r.status !== 200) throw httpError(502, `GitHub: ${r.body.message || r.status}`);
      const text = Buffer.from(r.body.content, "base64").toString("utf8");
      return { overrides: validateOverrides(JSON.parse(text)), sha: r.body.sha };
    },
    async write(overrides, sha, message) {
      const ref = await branch();
      const r = await gh(`/contents/${FILE}`, {
        method: "PUT",
        body: JSON.stringify({
          message, branch: ref,
          content: Buffer.from(pretty(overrides)).toString("base64"),
          ...(sha ? { sha } : {}),
        }),
      });
      if (r.status === 409 || (r.status === 422 && /sha/i.test(r.body.message || ""))) {
        throw httpError(409, "The corrections changed since you loaded them (another save?). Reload the page and redo your changes.");
      }
      if (r.status !== 200 && r.status !== 201) throw httpError(502, `GitHub: ${r.body.message || r.status}`);
      return { sha: r.body.content.sha, commit: r.body.commit?.html_url };
    },
    async status() {
      const ref = await branch();
      const r = await gh(`/actions/workflows/${WORKFLOW}/runs?branch=${encodeURIComponent(ref)}&per_page=1`);
      if (r.status !== 200) return { available: false };
      const run = r.body.workflow_runs?.[0];
      return run
        ? { available: true, status: run.status, conclusion: run.conclusion, created: run.created_at, event: run.event, url: run.html_url }
        : { available: true, status: "none" };
    },
  };
}

// Local development: read/write the file directly; `afterWrite` can rebuild the data.
export function fileStore(path, { afterWrite, status } = {}) {
  const sha = (text) => createHash("sha1").update(text).digest("hex");
  return {
    async read() {
      let text;
      try { text = await readFile(path, "utf8"); } catch { return { overrides: emptyOverrides(), sha: null }; }
      return { overrides: validateOverrides(JSON.parse(text)), sha: sha(text) };
    },
    async write(overrides, prevSha) {
      const cur = await this.read();
      if (cur.sha && prevSha !== cur.sha) throw httpError(409, "The corrections changed since you loaded them. Reload the page and redo your changes.");
      const text = pretty(overrides);
      await writeFile(path, text);
      afterWrite?.();
      return { sha: sha(text), commit: null };
    },
    async status() {
      return status ? status() : { available: false };
    },
  };
}

function describe(prev, next) {
  const n = (o) => Object.keys(o.schools).length + Object.values(o.games).reduce((a, g) => a + Object.keys(g).length, 0);
  return `Admin: update corrections (${n(next)} total, was ${n(prev)})`;
}

export async function handle(req, res, makeStore) {
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return send(res, 405, { error: "Use POST" });
    }
    const body = await readBody(req);
    if (!passwordOk(body.password)) {
      await sleep(1000); // slow down guessing
      return send(res, 401, { error: "Wrong password" });
    }
    const store = makeStore();
    switch (body.action) {
      case "login":
        return send(res, 200, { ok: true });
      case "load":
        return send(res, 200, await store.read());
      case "save": {
        const clean = validateOverrides(body.overrides);
        const prev = (await store.read()).overrides;
        return send(res, 200, await store.write(clean, body.sha ?? null, describe(prev, clean)));
      }
      case "status":
        return send(res, 200, await store.status());
      default:
        return send(res, 400, { error: "Unknown action" });
    }
  } catch (e) {
    return send(res, e.status || 500, { error: e.status ? e.message : `Server error: ${e.message}` });
  }
}
