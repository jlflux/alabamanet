// Secondary score sources, used only to fill in games DragonFly has no score for.
//   SI.com high school scoreboards (SBLive / AHSAA's stats partner)
//   MaxPreps state scoreboards
// Results are normalised to:
//   { src, date: "YYYY-MM-DD", teams: [{ name, alt: [extra names], score }], final: true }
// and stored per sport in data/external/<sport>.json so old dates are not refetched.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const SOURCES = {
  si: {
    boys: (d) => `https://www.si.com/high-school/stats/alabama/basketball/scores?date=${d}`,
    girls: (d) => `https://www.si.com/high-school/stats/alabama/girls-basketball/scores?date=${d}`,
    parse: parseSI,
  },
  maxpreps: {
    boys: (d) => `https://www.maxpreps.com/al/basketball/scores/?date=${mdy(d)}`,
    girls: (d) => `https://www.maxpreps.com/al/basketball/girls/scores/?date=${mdy(d)}`,
    parse: parseMaxPreps,
  },
};

function mdy(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${m}/${d}/${y}`;
}

async function getText(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${res.status}`);
      return await res.text();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** i));
    }
  }
  throw new Error(`GET ${url}: ${last}`);
}

function decodeEntities(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const localDate = (iso) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(iso));

export function parseSI(html) {
  const m = html.match(/data-react-props="(\{[^"]*\})"/);
  if (!m) return [];
  let data;
  try { data = JSON.parse(decodeEntities(m[1])); } catch { return []; }
  const nodes = data?.query?.scoreboardDate?.games?.nodes ?? [];
  const out = [];
  for (const g of nodes) {
    if (g.statusId !== 3 && !/final/i.test(g.longStatusText || "")) continue;
    const t = g.gameTeams || [];
    if (t.length !== 2) continue;
    const teams = t.map((x) => ({
      name: x.team?.name ?? "",
      state: x.team?.state?.abbrev ?? null,
      score: /^\d+$/.test(x.scoreText ?? "") ? Number(x.scoreText) : null,
    }));
    if (teams.some((x) => x.score === null || !x.name)) continue;
    out.push({ src: "si", id: g.id, date: localDate(g.date), teams, final: true });
  }
  return out;
}

export function parseMaxPreps(html) {
  const out = [];
  const re = /<li class="c"[^>]*data-contest-id="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/div><\/li>/g;
  let m;
  while ((m = re.exec(html))) {
    const [, id, body] = m;
    if (!/data-contest-state="boxscore"/.test(m[0])) continue;
    const href = (body.match(/href="https:\/\/www\.maxpreps\.com\/[a-z]{2}\/basketball\/(?:girls\/)?game\/([^/]+)\/([0-9-]+)\//) || []);
    const slug = href[1] || "";
    // MaxPreps shows a different day's games when the requested date has none,
    // so the game's own date (from its URL) is what counts.
    const md = (href[2] || "").match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    if (!md) continue;
    const gameDate = `${md[3]}-${md[1].padStart(2, "0")}-${md[2].padStart(2, "0")}`;
    const items = [...body.matchAll(/<li data-result="\d"[^>]*>([\s\S]*?)<\/li>/g)].map((x) => x[1]);
    if (items.length !== 2) continue;
    const teams = items.map((it) => {
      const score = (it.match(/<div class="score"\s*>\s*(\d+)\s*<\/div>/) || [])[1];
      const name = decodeEntities(((it.match(/<div class="name"\s*>([\s\S]*?)<\/div>/) || [])[1] || "").trim());
      return { name, score: score === undefined ? null : Number(score), alt: [] };
    });
    if (teams.some((x) => x.score === null || !x.name)) continue;
    // slug is "<school>-<city>-vs-<school>-<city>"; attach the half that starts with each name
    const halves = slug.split("-vs-").map((h) => h.replace(/-/g, " "));
    for (const t of teams) {
      const k = t.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const h = halves.find((x) => x.startsWith(k));
      if (h) t.alt.push(h);
    }
    out.push({ src: "maxpreps", id, date: gameDate, teams, final: true });
  }
  return out;
}

export async function updateExternal({ root, sport, dates, refetchDays = 10, offline = false, log = console.log }) {
  const dir = path.join(root, "data", "external");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${sport}.json`);
  let store = {};
  try { store = JSON.parse(await readFile(file, "utf8")); } catch {}
  const today = localDate(new Date().toISOString());
  const recent = localDate(new Date(Date.now() - refetchDays * 86400000).toISOString());
  let fetched = 0, failed = 0;
  for (const [src, cfg] of Object.entries(SOURCES)) {
    store[src] ??= {};
    const todo = offline ? [] : dates.filter((d) => d <= today && (d >= recent || !store[src][d]));
    const queue = [...todo];
    const worker = async () => {
      while (queue.length) {
        const d = queue.shift();
        try {
          const html = await getText(cfg[sport](d));
          store[src][d] = html ? cfg.parse(html, d) : [];
          fetched++;
        } catch (e) {
          failed++;
          log(`  ${src} ${d}: ${e.message}`);
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    };
    await Promise.all([worker(), worker()]);
  }
  await writeFile(file, JSON.stringify(store));
  const byId = new Map();
  for (const [src, byDate] of Object.entries(store)) for (const list of Object.values(byDate)) for (const g of list) byId.set(`${src}:${g.id}`, g);
  const games = [...byId.values()];
  log(`external ${sport}: ${fetched} pages fetched${failed ? `, ${failed} failed` : ""}, ${games.length} final scores on file`);
  return games;
}
