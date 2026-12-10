// Downloads the AHSAA basketball schedule files published by DragonFly MAX
// (the same JSON the public site al-max.dragonflyathletics.com reads) into
// .cache/dragonfly/<academicYear>/<sport>/<week>.json
//
// Usage: node scripts/fetch-dragonfly.mjs [academicYear]
//   academicYear is DragonFly's label: the calendar year the school year starts in
//   (2026 = the 2026-27 season). Defaults to the current season.

import { mkdir, writeFile, readFile, stat } from "node:fs/promises";
import path from "node:path";

const ORIGIN = "https://maxinfosite-api-live.dragonflyathletics.com";
const RULESET = "AHSAA";
const SPORTS = ["MBB", "WBB"];
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const CACHE = path.join(ROOT, ".cache", "dragonfly");

export function currentAcademicYear(d = new Date()) {
  // School year rolls over in July.
  return d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
}

async function getJson(url, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
  throw new Error(`GET ${url} failed: ${lastErr}`);
}

// ISO week (e.g. "2026-W49") that contains date d.
export function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

export async function fetchSeason(year = currentAcademicYear(), { log = console.log, refetchWeeksBack = 3 } = {}) {
  const index = await getJson(`${ORIGIN}/files/states/${RULESET}/schedules/${year}/index`);
  if (!index) throw new Error(`No DragonFly schedule index for ${RULESET} ${year}`);
  const dir = path.join(CACHE, String(year));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "index.json"), JSON.stringify(index));

  // Weeks older than `refetchWeeksBack` weeks ago are re-used from cache if present;
  // recent and future weeks are always re-downloaded (scores keep coming in).
  const cutoff = isoWeek(new Date(Date.now() - refetchWeeksBack * 7 * 86400000));
  const out = {};
  for (const sport of SPORTS) {
    const weeks = Object.keys(index.sports?.[sport] ?? {}).sort();
    const sdir = path.join(dir, sport);
    await mkdir(sdir, { recursive: true });
    out[sport] = [];
    let fetched = 0;
    // a few at a time to be polite
    const queue = [...weeks];
    const worker = async () => {
      while (queue.length) {
        const wk = queue.shift();
        const file = path.join(sdir, `${wk}.json`);
        let cached = false;
        if (wk < cutoff) {
          try { await stat(file); cached = true; } catch {}
        }
        if (!cached) {
          const data = await getJson(`${ORIGIN}/files/states/${RULESET}/schedules/${year}/${sport}/${wk}`);
          if (data) { await writeFile(file, JSON.stringify(data)); fetched++; }
        }
        out[sport].push(wk);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    log(`${sport}: ${weeks.length} weeks (${fetched} downloaded, ${weeks.length - fetched} from cache)`);
  }
  return { year, dir, weeks: out };
}

export async function loadSeason(year, sport) {
  const dir = path.join(CACHE, String(year), sport);
  const index = JSON.parse(await readFile(path.join(CACHE, String(year), "index.json"), "utf8"));
  const weeks = Object.keys(index.sports?.[sport] ?? {}).sort();
  const files = [];
  for (const wk of weeks) {
    try { files.push(JSON.parse(await readFile(path.join(dir, `${wk}.json`), "utf8"))); } catch {}
  }
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) { // run directly: node scripts/lib/dragonfly.mjs [year]
  const year = process.argv[2] ? Number(process.argv[2]) : currentAcademicYear();
  fetchSeason(year).catch((e) => { console.error(e); process.exit(1); });
}
