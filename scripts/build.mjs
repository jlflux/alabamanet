#!/usr/bin/env node
// Builds public/data/boys.json and public/data/girls.json
//
//   node scripts/build.mjs              fetch latest data and rebuild
//   node scripts/build.mjs --offline    rebuild from cached downloads only
//   node scripts/build.mjs --no-external  skip SI.com / MaxPreps backfill
//   node scripts/build.mjs --year 2026  DragonFly academic year (2026 = 2026-27)

import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fetchSeason, loadSeason, currentAcademicYear } from "./lib/dragonfly.mjs";
import { updateExternal } from "./lib/external.mjs";
import { displayName, aliasKeys, normKey, slugify } from "./lib/names.mjs";
import { rpi } from "./lib/rpi.mjs";
import { rate, holdout } from "./lib/ratings.mjs";
import { validateOverrides, emptyOverrides, gameKey, parseGameKey } from "./lib/overrides.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };

const YEAR = Number(opt("--year") ?? currentAcademicYear());
const SPORTS = [
  { key: "boys", code: "MBB", label: "Boys" },
  { key: "girls", code: "WBB", label: "Girls" },
];
const GAME_TYPES = new Set(["game", "tournamentGame", "classic", "triMatchGame"]);
const CLASS_ORDER = ["6A", "5A", "4A", "3A", "2A", "1A", "Private Double AA", "Private Single A", "Associate Member"];
const CLASS_SHORT = {
  "6A": "6A", "5A": "5A", "4A": "4A", "3A": "3A", "2A": "2A", "1A": "1A",
  "Private Double AA": "AA", "Private Single A": "A", "Associate Member": "Assoc",
};
const CLASS_LONG = Object.fromEntries(Object.entries(CLASS_SHORT).map(([k, v]) => [v, k]));
const SEASON_START = `${YEAR}-10-15`;
const SEASON_END = `${YEAR + 1}-03-31`;

const tz = "America/Chicago";
const fmtDate = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
const fmtTime = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
const localDate = (d) => fmtDate.format(d);

// NCAA quadrant cut lines (rank of opponent) for 362 Division I teams.
const NCAA_QUADS = { H: [30, 75, 160], N: [50, 100, 200], A: [75, 135, 240] };
const NCAA_TEAMS = 362;

function loadSport(files, code) {
  const orgs = new Map(), levels = new Map(), rows = new Map();
  for (const f of files) {
    for (const [id, o] of Object.entries(f.orgs ?? {})) orgs.set(id, o);
    for (const [id, l] of Object.entries(f.levels ?? {})) if (l[code]) levels.set(id, l[code]);
    for (const r of f.rows ?? []) {
      const prev = rows.get(r.contestId);
      if (!prev || (r.rev ?? 0) >= (prev.rev ?? 0)) rows.set(r.contestId, r);
    }
  }
  return { orgs, levels, rows };
}

const num = (s) => (s !== null && s !== undefined && /^\d{1,3}$/.test(String(s).trim()) ? Number(s) : null);

// +1: first participant is home, -1: second is home, 0: neutral
function siteOf(r, p1, p2, orgs) {
  const sides = [p1.side, p2.side];
  let base = 0;
  if (sides[0] === "home" && sides[1] === "away") base = 1;
  else if (sides[0] === "away" && sides[1] === "home") base = -1;
  else return 0;
  const home = base === 1 ? p1 : p2, away = base === 1 ? p2 : p1;
  const loc = r.location ?? {};
  const ln = normKey(loc.name), lc = normKey(loc.city);
  const hn = normKey(orgs.get(home.org)?.name), an = normKey(orgs.get(away.org)?.name);
  const hc = normKey(orgs.get(home.org)?.city);
  if (!ln) return r.type === "game" ? base : 0;
  if (hn && (ln === hn || ln.includes(hn) || hn.includes(ln))) return base;
  if (an && (ln === an || ln.includes(an) || an.includes(ln))) return -base;
  if (r.type === "game" && lc && lc === hc) return base;
  return 0;
}

function buildSport(sport, files, externalGames, now, overrides) {
  const { orgs, levels, rows } = loadSport(files, sport.code);
  const nowDate = localDate(now);

  // ---- games -------------------------------------------------------------
  const games = [];
  for (const r of rows.values()) {
    if (r.removed || !GAME_TYPES.has(r.type)) continue;
    if (!r.sports?.some((s) => s.code === sport.code && s.level === "Varsity")) continue;
    if (r.participants?.length !== 2) continue;
    const [p1, p2] = r.participants;
    if (!p1.org || !p2.org || p1.org === p2.org || !orgs.has(p1.org) || !orgs.has(p2.org)) continue;
    if (isPlaceholder(orgs.get(p1.org)) || isPlaceholder(orgs.get(p2.org))) continue;
    const start = new Date(r.start);
    const date = localDate(start);
    if (date < SEASON_START || date > SEASON_END) continue;
    let s1 = num(p1.score), s2 = num(p2.score);
    if (s1 !== null && s2 !== null && s1 === 0 && s2 === 0) s1 = s2 = null;
    let win = 0;
    if (s1 !== null && s2 !== null && s1 !== s2) win = s1 > s2 ? 1 : 2;
    else if (p1.result === "win" && p2.result !== "win") win = 1;
    else if (p2.result === "win" && p1.result !== "win") win = 2;
    if (s1 === null || s2 === null) s1 = s2 = null;
    // a score on a game dated after today is a data-entry error: ignore it
    if (date > nowDate) { s1 = s2 = null; win = 0; }
    // implausible scores (typos) are dropped too
    if (s1 !== null && (Math.max(s1, s2) > 160 || Math.abs(s1 - s2) > 100)) { s1 = s2 = null; }
    // 1-0 / 2-0 style scores are forfeits: they count in the record, not in scoring margin
    let ff = false;
    if (s1 !== null && Math.max(s1, s2) <= 2) { ff = true; s1 = s2 = null; }
    games.push({
      id: r.contestId,
      date,
      time: r.timeTbd ? "" : fmtTime.format(start),
      a: p1.org,
      b: p2.org,
      loc: siteOf(r, p1, p2, orgs),
      sa: s1,
      sb: s2,
      win,
      status: r.status === "cancelled" ? "cancelled" : "",
      src: s1 !== null || ff ? "d" : "",
      ff,
      type: r.type,
      title: r.title ?? (r.groups?.length ? "" : ""),
      venue: r.location?.name ?? "",
    });
  }

  // ---- duplicate entries ---------------------------------------------------
  // Schools sometimes enter the same game twice (e.g. once per bracket slot).
  // Same two teams, same day: keep one, preferring a scored, non-cancelled entry.
  const dupes = dedupe(games);

  // ---- teams -------------------------------------------------------------
  const used = new Set(games.flatMap((g) => [g.a, g.b]));
  for (const [id, l] of levels) if (l.ahsaaClass && CLASS_ORDER.includes(l.ahsaaClass)) used.add(id);
  for (const [id, o] of orgs) if (overrides.schools[o.code]?.cls && overrides.schools[o.code].cls !== "none") used.add(id);
  const teams = new Map();
  const slugs = new Set();
  for (const id of used) {
    const o = orgs.get(id);
    if (!o) continue;
    const lv = levels.get(id) ?? {};
    const dfCls = CLASS_ORDER.includes(lv.ahsaaClass) ? lv.ahsaaClass : null;
    const dfArea = dfCls ? lv.ahsaaArea || "" : "";
    const defaultName = displayName(o.name);
    // manual corrections (admin page) win over DragonFly
    const so = overrides.schools[o.code];
    let cls = dfCls, area = dfArea;
    if (so?.cls !== undefined) cls = so.cls === "none" ? null : CLASS_LONG[so.cls];
    if (so?.area !== undefined) area = so.area;
    if (!cls) area = "";
    const name = so?.name || defaultName;
    // URLs stay the same if a school is renamed
    let slug = slugify(defaultName);
    if (!cls && o.state && o.state !== "AL") slug = `${slug}-${o.state.toLowerCase()}`;
    if (slugs.has(slug)) slug = `${slug}-${slugify(o.city || o.code)}`;
    if (slugs.has(slug)) slug = `${slug}-${o.code.toLowerCase()}`;
    slugs.add(slug);
    teams.set(id, {
      org: id,
      id: slug,
      code: o.code,
      name,
      full: niceCity(o.name),
      city: niceCity(o.city),
      state: o.state || "",
      member: !!cls,
      cls,
      area,
      other: !cls ? otherLeague(lv, o) : "",
      renamed: !!so?.name,
      df: so ? [dfCls ? CLASS_SHORT[dfCls] : null, dfArea, defaultName] : null,
    });
  }
  // disambiguate identical display names: an AHSAA school keeps the plain name when it is the only
  // member with it; everyone else gets their state (out of state) or city (Alabama)
  const byName = new Map();
  for (const t of teams.values()) byName.set(t.name, [...(byName.get(t.name) ?? []), t]);
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    const members = list.filter((t) => t.member);
    for (const t of list) {
      if (t.renamed || (t.member && members.length === 1)) continue;
      t.name = `${t.name} (${t.state && t.state !== "AL" ? t.state : t.city || t.code})`;
    }
  }

  // ---- backfill from SI / MaxPreps ----------------------------------------
  const extStats = backfill(games, teams, externalGames, nowDate);

  // ---- manual game corrections (admin page) -----------------------------------
  const ovStats = applyGameOverrides(games, teams, overrides.games[sport.key] ?? {}, nowDate);

  // ---- ratings -----------------------------------------------------------
  const scored = games
    .filter((g) => g.sa !== null && !g.status)
    .map((g) => ({ a: g.a, b: g.b, sa: g.sa, sb: g.sb, loc: g.loc, date: g.date }));
  const results = games
    .filter((g) => g.win && !g.status)
    .map((g) => ({ a: g.a, b: g.b, winA: g.win === 1, loc: g.loc, date: g.date }));
  const teamList = [...teams.values()].map((t) => ({ id: t.org, member: t.member }));
  // each team's prior is its classification's average (out-of-state teams: their league)
  const groups = new Map([...teams.values()].map((t) => [t.org, t.cls ?? `other:${t.other}`]));

  const lastScored = scored.reduce((m, g) => (g.date > m ? g.date : m), "");
  const split = lastScored ? localDate(new Date(new Date(lastScored + "T12:00:00Z").getTime() - 7 * 86400000)) : null;
  const ho = split ? holdout(scored, teamList.map((t) => t.id), split, { groups }) : null;
  const sigma = ho ? ho.rmse : undefined;
  const { fit, ratings, winProb, em, sigma: sig } = rate({ teams: teamList, scored, results, sigma, opts: { groups } });

  // ---- ranks -------------------------------------------------------------
  const members = [...teams.values()].filter((t) => t.member && ratings.get(t.org).n > 0);
  const rankBy = (key, desc = true) => {
    const sorted = [...members].sort((x, y) => (desc ? 1 : -1) * (ratings.get(y.org)[key] - ratings.get(x.org)[key]));
    const m = new Map();
    sorted.forEach((t, i) => m.set(t.org, i + 1));
    return m;
  };
  const rk = {
    net: rankBy("net"), adjEM: rankBy("adjEM"), adjO: rankBy("adjO"), adjD: rankBy("adjD", false),
    tvi: rankBy("tvi"), sos: rankBy("sos"), luck: rankBy("luck"),
  };
  // straight RPI, from results only (forfeits included); ranked among AHSAA members with a result
  const rpis = rpi(results);
  rk.rpi = new Map(members.filter((t) => rpis.has(t.org))
    .sort((x, y) => rpis.get(y.org).rpi - rpis.get(x.org).rpi || rpis.get(y.org).wp - rpis.get(x.org).wp)
    .map((t, i) => [t.org, i + 1]));
  const N = members.length;
  const scale = N / NCAA_TEAMS;
  const quads = Object.fromEntries(Object.entries(NCAA_QUADS).map(([k, v]) => [k, v.map((x) => Math.round(x * scale))]));
  // a "virtual" NET rank for teams outside the AHSAA so quadrants work for every game
  const memberNets = members.map((t) => ratings.get(t.org).net).sort((a, b) => b - a);
  const netRank = (org) => {
    const t = teams.get(org);
    if (t.member && rk.net.has(org)) return rk.net.get(org);
    const v = ratings.get(org).net;
    let lo = 0; while (lo < memberNets.length && memberNets[lo] > v) lo++;
    return lo + 1;
  };
  const quadOf = (oppOrg, loc) => {
    const r = netRank(oppOrg);
    const cut = quads[loc > 0 ? "H" : loc < 0 ? "A" : "N"];
    return r <= cut[0] ? 1 : r <= cut[1] ? 2 : r <= cut[2] ? 3 : 4;
  };

  // ---- records -----------------------------------------------------------
  const rec = new Map([...teams.keys()].map((id) => [id, {
    w: 0, l: 0, aw: 0, al: 0, hw: 0, hl: 0, rw: 0, rl: 0, nw: 0, nl: 0,
    q: [[0, 0], [0, 0], [0, 0], [0, 0]], ncSos: 0, ncN: 0, ew: 0, en: 0, last: [],
  }]));
  const sameArea = (x, y) => x.member && y.member && x.cls === y.cls && x.area && x.area === y.area;
  for (const g of [...games].sort((x, y) => (x.date < y.date ? -1 : 1))) {
    if (g.status) continue;
    const A = teams.get(g.a), B = teams.get(g.b);
    const ra = rec.get(g.a), rb = rec.get(g.b);
    if (g.win) {
      const aw = g.win === 1;
      for (const [r, me, opp, won, loc] of [[ra, A, B, aw, g.loc], [rb, B, A, !aw, -g.loc]]) {
        r[won ? "w" : "l"]++;
        const where = loc > 0 ? "h" : loc < 0 ? "r" : "n";
        r[where + (won ? "w" : "l")]++;
        r.q[quadOf(opp.org, loc) - 1][won ? 0 : 1]++;
        if (sameArea(me, opp)) r[won ? "aw" : "al"]++;
        else { r.ncSos += em(opp.org); r.ncN++; }
        r.last.push(won ? "W" : "L");
      }
    } else if (g.date >= nowDate && !g.status) {
      // future game: expected wins
      const p = winProb(g.a, g.b, g.loc);
      ra.ew += p; ra.en++;
      rb.ew += 1 - p; rb.en++;
    }
  }
  const ncRank = (() => {
    const list = members.filter((t) => rec.get(t.org).ncN > 0)
      .sort((x, y) => rec.get(y.org).ncSos / rec.get(y.org).ncN - rec.get(x.org).ncSos / rec.get(x.org).ncN);
    return new Map(list.map((t, i) => [t.org, i + 1]));
  })();

  // ---- output ------------------------------------------------------------
  const order = [...teams.values()].sort((x, y) => {
    const rx = rk.net.get(x.org) ?? 1e9, ry = rk.net.get(y.org) ?? 1e9;
    if (rx !== ry) return rx - ry;
    if (x.member !== y.member) return x.member ? -1 : 1;
    return x.name.localeCompare(y.name);
  });
  const index = new Map(order.map((t, i) => [t.org, i]));
  const r1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
  const r3 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);
  const r4 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10000) / 10000);
  const outTeams = order.map((t) => {
    const r = ratings.get(t.org), c = rec.get(t.org), p = rpis.get(t.org);
    return {
      id: t.id, code: t.code, name: t.name, full: t.full, city: t.city, st: t.state,
      df: t.df ?? undefined,
      cls: t.cls ? CLASS_SHORT[t.cls] : null, area: t.area, other: t.other || undefined,
      gp: r.n,
      w: c.w, l: c.l, aw: c.aw, al: c.al,
      home: [c.hw, c.hl], road: [c.rw, c.rl], neut: [c.nw, c.nl],
      q: c.q,
      net: r1(r.net), em: r1(r.adjEM), o: r1(r.adjO), d: r1(r.adjD),
      tvi: r3(r.tvi), sos: r1(r.sos), ncsos: c.ncN ? r1(c.ncSos / c.ncN) : null, luck: r3(r.luck),
      rpi: p ? r4(p.rpi) : null, wp: p ? r4(p.wp) : null, owp: p ? r4(p.owp) : null, oowp: p ? r4(p.oowp) : null,
      rk: t.member && rk.net.has(t.org) ? {
        net: rk.net.get(t.org), em: rk.adjEM.get(t.org), o: rk.adjO.get(t.org), d: rk.adjD.get(t.org),
        tvi: rk.tvi.get(t.org), sos: rk.sos.get(t.org), ncsos: ncRank.get(t.org) ?? null, luck: rk.luck.get(t.org),
        rpi: rk.rpi.get(t.org) ?? null,
      } : null,
      vr: netRank(t.org),
      bs: r.beatShare.map((x) => Math.round(x * 1000) / 1000),
      proj: [r1(c.w + c.ew), r1(c.l + (c.en - c.ew))],
      streak: streakOf(c.last),
    };
  });
  const outGames = games
    .sort((x, y) => (x.date === y.date ? (x.time < y.time ? -1 : 1) : x.date < y.date ? -1 : 1))
    .map((g) => [
      g.date, g.time, index.get(g.a), index.get(g.b), g.loc, g.sa, g.sb, g.win,
      g.status === "removed" ? "r" : g.status ? "x" : g.src,
      g.type === "game" ? "" : g.type === "tournamentGame" ? "T" : g.type === "classic" ? "C" : "M",
      g.title || "", g.venue || "", g.ff ? 1 : 0,
      g.orig ?? 0,
    ]);
  const classCounts = {};
  for (const t of outTeams) if (t.cls) classCounts[t.cls] = (classCounts[t.cls] ?? 0) + 1;

  return {
    sport: sport.key,
    label: sport.label,
    season: `${YEAR}-${String((YEAR + 1) % 100).padStart(2, "0")}`,
    updated: now.toISOString(),
    through: lastScored,
    model: {
      mu: r3(fit.mu), hca: r3(fit.hca), sigma: r3(sig ?? 12),
      games: scored.length, results: results.length, ranked: N,
      holdout: ho ? { games: ho.games, rmse: r1(ho.rmse), correct: r3(ho.correct), from: ho.splitDate } : null,
      quads,
    },
    sources: {
      dragonfly: games.filter((g) => g.src === "d").length,
      si: games.filter((g) => g.src === "s").length,
      maxpreps: games.filter((g) => g.src === "m").length,
      unscored: games.filter((g) => !g.status && g.sa === null && !g.win && g.date < nowDate).length,
      duplicatesDropped: dupes,
      corrected: ovStats.applied,
      correctionsUnmatched: ovStats.unmatched.length,
      ...Object.fromEntries(Object.entries(extStats).filter(([k]) => k !== "conflicts")),
    },
    // for the admin page: games where DragonFly and MaxPreps / SI.com disagree, and corrections that matched nothing
    review: {
      conflicts: extStats.conflicts.map((c) => {
        const A = teams.get(c.a), B = teams.get(c.b);
        const key = gameKey(c.date, A.code, B.code);
        return { key, date: c.date, a: A.code, b: B.code, df: c.df, ext: c.ext, src: c.src, winner: Math.sign(c.df[0] - c.df[1]) !== Math.sign(c.ext[0] - c.ext[1]) };
      }),
      unmatched: ovStats.unmatched,
    },
    classes: Object.keys(CLASS_SHORT).map((k) => CLASS_SHORT[k]).filter((c) => classCounts[c]),
    teams: outTeams,
    games: outGames,
  };
}

// Apply corrections from data/overrides.json to this sport's games.
function applyGameOverrides(games, teams, ov, nowDate) {
  const stats = { applied: 0, unmatched: [] };
  const byCode = new Map([...teams.values()].map((t) => [t.code, t]));
  const seen = new Set();
  for (const g of games) {
    const A = teams.get(g.a), B = teams.get(g.b);
    const key = gameKey(g.date, A.code, B.code);
    const o = ov[key];
    if (!o) continue;
    seen.add(key);
    if (o.ok && !o.remove && !o.score && !o.winner && !o.home) { g.reviewed = true; continue; }
    g.orig = [g.sa, g.sb, g.win, g.status ? "x" : g.src, g.loc];
    if (o.remove) { g.status = "removed"; stats.applied++; continue; }
    if (o.home !== undefined) g.loc = o.home === "neutral" ? 0 : o.home === A.code ? 1 : -1;
    if (o.score) {
      const sa = o.score[A.code], sb = o.score[B.code];
      g.win = sa > sb ? 1 : 2;
      g.ff = Math.max(sa, sb) <= 2;
      g.sa = g.ff ? null : sa;
      g.sb = g.ff ? null : sb;
      g.status = "";
      g.src = "o";
    } else if (o.winner) {
      g.win = o.winner === A.code ? 1 : 2;
      g.sa = g.sb = null;
      g.ff = false;
      g.status = "";
      g.src = "o";
    }
    stats.applied++;
  }
  for (const [key, o] of Object.entries(ov)) {
    if (seen.has(key)) continue;
    const k = parseGameKey(key);
    const A = byCode.get(k.codes[0]), B = byCode.get(k.codes[1]);
    if (o.add && A && B && (o.score || o.winner) && k.date <= nowDate) {
      const sa = o.score?.[A.code] ?? null, sb = o.score?.[B.code] ?? null;
      const ff = sa !== null && Math.max(sa, sb) <= 2;
      games.push({
        id: `ov-${key}`, date: k.date, time: "", a: A.org, b: B.org,
        loc: o.home === A.code ? 1 : o.home === B.code ? -1 : 0,
        sa: ff ? null : sa, sb: ff ? null : sb, win: sa !== null ? (sa > sb ? 1 : 2) : o.winner === A.code ? 1 : 2,
        ff, status: "", src: "o", type: "game", title: "", venue: "", orig: ["", "", 0, "add", 0],
      });
      stats.applied++;
    } else if (!o.add || (A && B)) {
      stats.unmatched.push(key);
    }
  }
  return stats;
}

// DragonFly uses fake "schools" for TBD bracket slots and officials' associations.
function isPlaceholder(o) {
  const n = (o?.name || "").trim();
  return !n || /^tbd\b/i.test(n) || /^BK\d+\b/.test(n) || /\(basketball\)/i.test(n) || /^(bye|winner|loser)\b/i.test(n);
}

function niceCity(c) {
  const s = (c || "").trim().replace(/\s+/g, " ");
  return s === s.toUpperCase() ? s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()) : s;
}

function dedupe(games) {
  const groups = new Map();
  for (const g of games) {
    const k = `${g.date}|${[g.a, g.b].sort().join("|")}`;
    groups.set(k, [...(groups.get(k) ?? []), g]);
  }
  const drop = new Set();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const score = (g) => (g.status ? 0 : g.sa !== null ? 3 : g.win ? 2 : 1);
    const sorted = [...list].sort((x, y) => score(y) - score(x));
    const keep = [sorted[0]];
    for (const g of sorted.slice(1)) {
      // two different final scores on one day is possible only as a data error; keep both scored entries
      // if they disagree, otherwise drop the extra copy
      const same = keep.some((k) => k.sa === null || g.sa === null || (k.a === g.a ? k.sa === g.sa && k.sb === g.sb : k.sa === g.sb && k.sb === g.sa));
      if (same) drop.add(g); else keep.push(g);
    }
  }
  for (let i = games.length - 1; i >= 0; i--) if (drop.has(games[i])) games.splice(i, 1);
  return drop.size;
}

function otherLeague(lv, o) {
  if (lv.ghsaClassification || lv.ghsaRegion) return "GHSA";
  if (lv.mhsaaClass) return "MHSAA";
  if (lv.tssaaClass || lv.tssaaDivision) return "TSSAA";
  if (lv.fhsaaClass) return "FHSAA";
  if (o.state === "AL") return "AL";
  return o.state || "";
}

function streakOf(list) {
  if (!list.length) return "";
  const last = list[list.length - 1];
  let n = 0;
  for (let i = list.length - 1; i >= 0 && list[i] === last; i--) n++;
  return `${last}${n}`;
}

// Fill missing scores (and add missing games) from SI.com / MaxPreps finals.
function backfill(games, teams, ext, nowDate) {
  const stats = { extFilled: 0, extAdded: 0, extAgree: 0, extConflict: 0, conflicts: [] };
  if (!ext?.length) return stats;
  const alias = new Map(); // key -> Set(org)
  const teamKeys = new Map();
  for (const t of teams.values()) {
    if (t.state && t.state !== "AL") continue;
    const keys = aliasKeys(t.full, t.name, t.city);
    teamKeys.set(t.org, new Set(keys));
    for (const k of keys) alias.set(k, new Set([...(alias.get(k) ?? []), t.org]));
  }
  const extKeys = (x) => [normKey(x.name), ...(x.alt ?? []).map(normKey)].filter(Boolean);
  const matches = (x, org) => extKeys(x).some((k) => teamKeys.get(org)?.has(k));
  const resolve = (x) => {
    const hits = new Set();
    for (const k of extKeys(x)) {
      const s = alias.get(k);
      if (s && s.size === 1) hits.add([...s][0]);
    }
    return hits.size === 1 ? [...hits][0] : null;
  };
  const dayDiff = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
  const byPair = new Map();
  for (const g of games) {
    const k = [g.a, g.b].sort().join("|");
    byPair.set(k, [...(byPair.get(k) ?? []), g]);
  }
  const seen = new Set();
  // MaxPreps first: it agreed with DragonFly slightly more often than SI did
  for (const e of ext.sort((x, y) => (x.src === y.src ? 0 : x.src === "maxpreps" ? -1 : 1))) {
    if (e.date > nowDate) continue;
    const [x, y] = e.teams;
    let a = resolve(x), b = resolve(y);
    // fall back to finding an unscored DragonFly game that both names fit
    let target = null;
    if (a && b && a !== b) {
      const list = byPair.get([a, b].sort().join("|")) ?? [];
      const near = list.filter((g) => dayDiff(g.date, e.date) <= 1).sort((p, q) => dayDiff(p.date, e.date) - dayDiff(q.date, e.date));
      target = near.find((g) => g.sa !== null || g.win) ?? near[0] ?? null;
      if (!target && list.some((g) => dayDiff(g.date, e.date) <= 3)) continue;
    } else {
      target = games.find((g) => g.sa === null && !g.win && dayDiff(g.date, e.date) <= 1 &&
        ((matches(x, g.a) && matches(y, g.b)) || (matches(x, g.b) && matches(y, g.a)))) ?? null;
      if (target) { a = matches(x, target.a) ? target.a : target.b; b = a === target.a ? target.b : target.a; }
    }
    if (target) {
      if (target.sa !== null) {
        // already scored: use it to audit the name matching
        const same = (target.a === a && target.sa === x.score && target.sb === y.score) ||
          (target.a !== a && target.sa === y.score && target.sb === x.score);
        stats[same ? "extAgree" : "extConflict"]++;
        stats[`${e.src}${same ? "Agree" : "Conflict"}`] = (stats[`${e.src}${same ? "Agree" : "Conflict"}`] ?? 0) + 1;
        if (!same && target.src === "d") {
          const ext = target.a === a ? [x.score, y.score] : [y.score, x.score];
          if (!stats.conflicts.some((c) => c.game === target)) stats.conflicts.push({ game: target, date: target.date, a: target.a, b: target.b, df: [target.sa, target.sb], ext, src: e.src });
        }
        continue;
      }
      if (target.win) continue;
      const flip = target.a !== a;
      const sx = x.score, sy = y.score;
      if (sx === sy) continue;
      target.sa = flip ? sy : sx;
      target.sb = flip ? sx : sy;
      target.win = target.sa > target.sb ? 1 : 2;
      if (Math.max(sx, sy) <= 2) { target.ff = true; target.sa = target.sb = null; }
      target.src = e.src === "si" ? "s" : "m";
      if (target.status === "cancelled") target.status = "";
      stats.extFilled++;
      continue;
    }
    if (!a || !b || a === b) continue;
    if (!teams.get(a).member && !teams.get(b).member) continue;
    const key = [a, b].sort().join("|") + "|" + e.date;
    if (seen.has(key)) continue;
    seen.add(key);
    if (x.score === y.score) continue;
    const forfeit = Math.max(x.score, y.score) <= 2;
    const g = {
      id: `${e.src}-${e.id}`, date: e.date, time: "", a, b, loc: 0,
      sa: forfeit ? null : x.score, sb: forfeit ? null : y.score, win: x.score > y.score ? 1 : 2, ff: forfeit,
      status: "", src: e.src === "si" ? "s" : "m", type: "game", title: "", venue: "",
    };
    games.push(g);
    const pk = [a, b].sort().join("|");
    byPair.set(pk, [...(byPair.get(pk) ?? []), g]);
    stats.extAdded++;
  }
  return stats;
}

async function main() {
  const now = new Date();
  if (!flag("--offline")) {
    console.log(`Fetching DragonFly AHSAA basketball schedules (${YEAR}-${YEAR + 1})...`);
    await fetchSeason(YEAR);
  }
  await mkdir(path.join(ROOT, "public", "data"), { recursive: true });
  const overrides = await loadOverrides();
  const nSchools = Object.keys(overrides.schools).length;
  const nGames = Object.values(overrides.games).reduce((a, g) => a + Object.keys(g).length, 0);
  if (nSchools || nGames) console.log(`Corrections: ${nSchools} schools, ${nGames} games (data/overrides.json)`);
  const review = {};
  const meta = { updated: now.toISOString(), season: `${YEAR}-${String((YEAR + 1) % 100).padStart(2, "0")}`, sports: {} };
  for (const sport of SPORTS) {
    const files = await loadSeason(YEAR, sport.code);
    let ext = [];
    if (!flag("--no-external")) {
      // dates that have DragonFly varsity games
      const dates = new Set();
      for (const f of files) for (const r of f.rows ?? []) if (r.start) {
        const d = localDate(new Date(r.start));
        if (d >= SEASON_START && d <= localDate(now)) dates.add(d);
      }
      try {
        ext = await updateExternal({ root: ROOT, sport: sport.key, dates: [...dates].sort(), offline: flag("--offline") });
      } catch (e) {
        console.warn(`external scores skipped: ${e.message}`);
      }
    }
    const data = buildSport(sport, files, ext, now, overrides);
    review[sport.key] = data.review;
    delete data.review;
    await writeFile(path.join(ROOT, "public", "data", `${sport.key}.json`), JSON.stringify(data));
    meta.sports[sport.key] = { through: data.through, teams: data.model.ranked, games: data.model.games };
    const s = data.sources;
    console.log(
      `${sport.label}: ${data.model.ranked} ranked teams, ${data.model.games} scored games ` +
      `(DragonFly ${s.dragonfly}, SI ${s.si}, MaxPreps ${s.maxpreps}; ${s.extFilled} filled, ${s.extAdded} added; ${s.unscored} past games still unscored). ` +
      `audit: ${s.extAgree} agree / ${s.extConflict} differ. ` +
      (s.corrected || s.correctionsUnmatched ? `${s.corrected} corrections applied${s.correctionsUnmatched ? `, ${s.correctionsUnmatched} matched no game` : ""}. ` : "") +
      `HCA ${data.model.hca}, sigma ${data.model.sigma}` +
      (data.model.holdout ? `, holdout since ${data.model.holdout.from}: ${data.model.holdout.games} games, ${(data.model.holdout.correct * 100).toFixed(1)}% winners, RMSE ${data.model.holdout.rmse}` : ""),
    );
  }
  await writeFile(path.join(ROOT, "public", "data", "meta.json"), JSON.stringify(meta));
  await writeFile(path.join(ROOT, "public", "data", "review.json"), JSON.stringify(review));
}

async function loadOverrides() {
  let raw;
  try {
    raw = await readFile(path.join(ROOT, "data", "overrides.json"), "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return emptyOverrides();
    throw e;
  }
  return validateOverrides(JSON.parse(raw));
}

main().catch((e) => { console.error(e); process.exit(1); });
