/* ANET Rankings (Alabama NET) - NET-style ratings for AHSAA basketball. Plain JS, no build step. */
(() => {
  "use strict";

  // ---------- helpers ----------
  const $ = (s, el = document) => el.querySelector(s);
  const params = new URLSearchParams(location.search);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const PAGE = document.body.dataset.page;
  const GENDER = (() => {
    const p = params.get("g");
    if (p === "boys" || p === "girls") { try { localStorage.setItem("g", p); } catch {} return p; }
    try { return localStorage.getItem("g") === "girls" ? "girls" : "boys"; } catch { return "boys"; }
  })();
  const CLASS_NAMES = { "6A": "Class 6A", "5A": "Class 5A", "4A": "Class 4A", "3A": "Class 3A", "2A": "Class 2A", "1A": "Class 1A", AA: "Private Double AA", A: "Private Single A", Assoc: "Associate Member" };

  function url(page, extra = {}) {
    const q = new URLSearchParams({ g: GENDER, ...extra });
    for (const [k, v] of [...q]) if (v === "" || v === undefined || v === null) q.delete(k);
    return `${page}?${q}`;
  }
  const teamUrl = (t) => url("team", { t: t.id });
  const teamLink = (t, withRank = true) => {
    const r = withRank && t.rk ? `<span class="rk" style="min-width:0;margin:0 3px 0 0">${t.rk.net}</span>` : "";
    return `${r}<a href="${teamUrl(t)}">${esc(t.name)}</a>`;
  };

  // standard normal CDF
  function phi(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
    return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
  }
  const sgn = (x, d = 1) => (x === null || x === undefined ? "" : (x > 0 ? "+" : x < 0 ? "" : "") + x.toFixed(d));
  const dec3 = (x) => (x === null || x === undefined ? "" : (x > 0 ? "+" : x < 0 ? "-" : "") + Math.abs(x).toFixed(3).replace(/^0/, ""));
  const dec4 = (x) => (x === null || x === undefined ? "" : x.toFixed(4).replace(/^0/, ""));
  const fx = (x, d = 1) => (x === null || x === undefined ? "" : x.toFixed(d));
  const pct = (p) => (p > 0.995 ? ">99%" : p < 0.005 ? "<1%" : `${Math.round(p * 100)}%`);
  const rec = (a) => `${a[0]}-${a[1]}`;
  const rk = (n) => (n ? `<span class="rk">${n}</span>` : "");
  const todayCT = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  function dateLabel(iso, opts = { weekday: "short", month: "short", day: "numeric" }) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-US", opts);
  }
  const addDays = (iso, n) => {
    const [y, m, d] = iso.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return t.toISOString().slice(0, 10);
  };

  // ---------- data ----------
  async function loadData() {
    const res = await fetch(`data/${GENDER}.json`);
    if (!res.ok) throw new Error(`Could not load ${GENDER} data (${res.status})`);
    const D = await res.json();
    D.byId = new Map(D.teams.map((t, i) => { t.i = i; return [t.id, t]; }));
    D.members = D.teams.filter((t) => t.cls);
    D.ranked = D.teams.filter((t) => t.rk);
    D.games = D.games.map((g, k) => ({
      k, date: g[0], time: g[1], a: D.teams[g[2]], b: D.teams[g[3]], loc: g[4], sa: g[5], sb: g[6], win: g[7],
      src: g[8], kind: g[9], title: g[10], venue: g[11], ff: !!g[12], orig: g[13] || null,
    })).filter((g) => g.src !== "r"); // "r" = removed by a correction
    D.today = todayCT();
    return D;
  }

  // predicted points for team a vs b; loc = +1 when a is home
  function predict(D, a, b, loc) {
    const m = D.model;
    const pa = a.o + b.d - m.mu + (m.hca * loc) / 2;
    const pb = b.o + a.d - m.mu - (m.hca * loc) / 2;
    return { pa, pb, p: phi((pa - pb) / m.sigma) };
  }
  const netRank = (t) => (t.rk ? t.rk.net : t.vr);
  function quad(D, opp, loc) {
    const cut = D.model.quads[loc > 0 ? "H" : loc < 0 ? "A" : "N"];
    const r = netRank(opp);
    return r <= cut[0] ? 1 : r <= cut[1] ? 2 : r <= cut[2] ? 3 : 4;
  }
  // TVI value of a result: win (1) or loss (0) minus the share of AHSAA teams expected to win the same game
  const tviValue = (D, opp, loc, won) => (won ? 1 : 0) - opp.bs[loc > 0 ? 0 : loc < 0 ? 2 : 1];

  // the game from one team's point of view
  function view(g, t) {
    const me = g.a === t;
    return {
      g, opp: me ? g.b : g.a, loc: me ? g.loc : -g.loc,
      ps: me ? g.sa : g.sb, os: me ? g.sb : g.sa,
      won: g.win ? (g.win === 1) === me : null,
    };
  }
  const isFinal = (g) => !!g.win;
  const isCancelled = (g) => g.src === "x";
  const SRC_NAMES = { d: "DragonFly", m: "MaxPreps", s: "SI.com", x: "DragonFly (cancelled)", "": "DragonFly" };
  // small tag saying where a final score came from, or that it was corrected by hand
  function srcTag(g) {
    if (g.src === "m") return ' <span class="tag" title="Score from MaxPreps">MP</span>';
    if (g.src === "s") return ' <span class="tag" title="Score from SI.com">SI</span>';
    if (g.src !== "o" || !g.orig) return "";
    const [sa, sb, win, src, loc] = g.orig;
    let was;
    if (src === "add") was = "Game added by hand: no source listed it.";
    else {
      const from = SRC_NAMES[src] || src;
      was = sa !== null && sa !== "" ? `${from} had ${g.a.name} ${sa}, ${g.b.name} ${sb}.`
        : win ? `${from} had ${(win === 1 ? g.a : g.b).name} winning, no score.` : `${from} had no result.`;
      if (loc !== g.loc && sa === g.sa && sb === g.sb && win === g.win) was = "Game site corrected by hand.";
    }
    return ` <span class="tag" title="Corrected by hand. ${esc(was)}">fixed</span>`;
  }
  const scoreText = (g, ps, os) => (ps !== null ? `${ps}-${os}` : g.ff ? "forfeit" : "(no score)");

  // ---------- chrome ----------
  function header(D) {
    const nav = [["index", "NET", "rankings"], ["rpi", "RPI", "rpi"], ["games", "Games", "games"], ["matchup", "Matchup", "matchup"], ["about", "About", "about"]];
    // same page and parameters, other gender (team slugs are shared by a school's boys and girls teams)
    const gHref = (g) => { const q = new URLSearchParams(location.search); q.set("g", g); return `?${q}`; };
    $("#top").innerHTML = `
      <div class="brandline">ANET RANKINGS (ALABAMA NET) &middot; AHSAA BASKETBALL</div>
      <div class="nav">
        <a class="brand" href="${url("index")}">A<b>NET</b></a>
        ${nav.map(([p, label, key]) => `<a class="item${PAGE === key ? " on" : ""}" href="${url(p)}">${label}</a>`).join("")}
        <span class="spacer"></span>
        <span class="gtoggle"><a href="${gHref("boys")}" class="${GENDER === "boys" ? "on" : ""}">Boys</a><a href="${gHref("girls")}" class="${GENDER === "girls" ? "on" : ""}">Girls</a></span>
        <input type="search" id="teamsearch" placeholder="Search teams" list="teamlist" autocomplete="off" aria-label="Search teams">
        <datalist id="teamlist"></datalist>
      </div>`;
    if (D) {
      $("#teamlist").innerHTML = D.teams.filter((t) => t.cls || t.gp).map((t) => `<option value="${esc(t.name)}">${esc(t.cls ? `${t.cls} · ${t.city}` : t.st)}</option>`).join("");
      const go = () => {
        const v = $("#teamsearch").value.trim().toLowerCase();
        if (!v) return;
        const t = D.teams.find((x) => x.name.toLowerCase() === v) || D.teams.find((x) => x.name.toLowerCase().startsWith(v)) || D.teams.find((x) => x.full.toLowerCase().includes(v));
        if (t) location.href = teamUrl(t);
      };
      $("#teamsearch").addEventListener("change", go);
      $("#teamsearch").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    }
  }
  function footer(D) {
    const f = $("#foot");
    if (!f) return;
    const upd = D ? new Date(D.updated).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
    f.innerHTML = `Scores from <a href="https://al-max.dragonflyathletics.com/sites/AHSAA/schedules?team=Varsity&sport=Basketball">DragonFly MAX</a> (AHSAA schedules), with gaps filled from MaxPreps and SI.com.
      ${upd ? `Updated ${esc(upd)} CT.` : ""} Not affiliated with the AHSAA or NCAA. <a href="${url("about")}">How it works</a>`;
  }
  function throughLine(D) {
    if (!D.through) return "";
    return `Data through games of ${dateLabel(D.through, { weekday: "long", month: "long", day: "numeric" })} (${D.model.games.toLocaleString()} games)`;
  }
  function classBar(D, current, make) {
    const all = [["", "All"], ...D.classes.filter((c) => c !== "Assoc").map((c) => [c, c])];
    return `<div class="classbar">${all.map(([c, label]) => `<a href="${make(c)}" class="${(current || "") === c ? "on" : ""}" title="${esc(CLASS_NAMES[c] || "All classifications")}">${label}</a>`).join("")}</div>`;
  }

  // ---------- rankings ----------
  const COLS = [
    { key: "net", label: "NET", get: (t) => t.net, fmt: (t) => sgn(t.net, 1), rk: (t) => null, desc: true, title: "NET score: blend of adjusted efficiency and Team Value Index, in points" },
    { key: "em", label: "AdjEM", get: (t) => t.em, fmt: (t) => sgn(t.em, 1), rk: (t) => t.rk?.em, desc: true, title: "Adjusted efficiency margin: points better than an average AHSAA team per game on a neutral floor" },
    { key: "o", label: "AdjO", get: (t) => t.o, fmt: (t) => fx(t.o, 1), rk: (t) => t.rk?.o, desc: true, title: "Adjusted offense: points per game vs an average defense" },
    { key: "d", label: "AdjD", get: (t) => t.d, fmt: (t) => fx(t.d, 1), rk: (t) => t.rk?.d, desc: false, title: "Adjusted defense: points allowed per game vs an average offense (lower is better)" },
    { key: "tvi", label: "TVI", get: (t) => t.tvi, fmt: (t) => dec3(t.tvi), rk: (t) => t.rk?.tvi, desc: true, title: "Team Value Index: results-based, per game, vs what an average team would do against the same schedule" },
    { key: "sos", label: "SOS", get: (t) => t.sos, fmt: (t) => sgn(t.sos, 1), rk: (t) => t.rk?.sos, desc: true, title: "Strength of schedule: average AdjEM of opponents played", sep: true },
    { key: "ncsos", label: "NA SOS", get: (t) => t.ncsos, fmt: (t) => sgn(t.ncsos, 1), rk: (t) => t.rk?.ncsos, desc: true, title: "Non-area strength of schedule" },
  ];
  async function rankings() {
    const D = await loadData();
    header(D);
    const cls = params.get("c") || "";
    let sortKey = params.get("s") || "rk";
    let sortDesc = params.get("o") !== "asc";
    const title = `${D.season.replace(/^(\d{4})-(\d{2})$/, "$1-$2")} AHSAA ${D.label} Basketball ANET Rankings`;
    document.title = title;
    const list = D.teams.filter((t) => t.cls && (!cls || t.cls === cls));
    const clsRank = new Map(list.filter((t) => t.rk).sort((x, y) => x.rk.net - y.rk.net).map((t, i) => [t, i + 1]));

    const sorters = {
      rk: (t) => (t.rk ? t.rk.net : 1e6),
      team: (t) => t.name.toLowerCase(),
      cls: (t) => ["6A", "5A", "4A", "3A", "2A", "1A", "AA", "A", "Assoc"].indexOf(t.cls) * 100 + (Number(t.area) || 99),
      wl: (t) => (t.w + t.l ? t.w / (t.w + t.l) + t.w / 1000 : -1),
      q1: (t) => t.q[0][0] * 100 - t.q[0][1],
      q2: (t) => t.q[1][0] * 100 - t.q[1][1],
      q3: (t) => t.q[2][0] * 100 - t.q[2][1],
      q4: (t) => t.q[3][0] * 100 - t.q[3][1],
    };
    for (const c of COLS) sorters[c.key] = c.get;
    const natural = { rk: false, team: false, cls: false, d: false };

    function draw() {
      const get = sorters[sortKey] || sorters.rk;
      const rows = [...list].sort((x, y) => {
        const a = get(x), b = get(y);
        const na = a === null || a === undefined || (sortKey !== "rk" && !x.rk), nb = b === null || b === undefined || (sortKey !== "rk" && !y.rk);
        if (na !== nb) return na ? 1 : -1;
        if (a === b) return (x.rk?.net ?? 1e6) - (y.rk?.net ?? 1e6);
        return (a < b ? -1 : 1) * (sortDesc ? -1 : 1);
      });
      const th = (key, label, cls = "", title = "") =>
        `<th class="sort${sortKey === key ? " on" : ""} ${cls}" data-k="${key}"${title ? ` title="${esc(title)}"` : ""}>${label}</th>`;
      const head = `
        <thead>
          <tr class="group"><th class="blank" colspan="${cls ? 6 : 5}"></th><th></th><th colspan="4">Ratings</th><th colspan="2" class="sep">Strength of Schedule</th><th colspan="4" class="sep">Quadrant Record</th></tr>
          <tr>
            ${th("rk", "Rk", "n", "NET rank among all AHSAA teams")}
            ${cls ? `<th class="n" title="Rank within ${esc(CLASS_NAMES[cls])}">${esc(cls)}</th>` : ""}
            ${th("team", "Team", "")}
            ${th("cls", "Cls", "c", "Classification")}
            <th class="c" title="Area (as listed in DragonFly)">Area</th>
            ${th("wl", "W-L", "c")}
            ${COLS.map((c) => th(c.key, c.label, `n${c.sep ? " sep" : ""}`, c.title)).join("")}
            ${["q1", "q2", "q3", "q4"].map((q, i) => th(q, `Q${i + 1}`, `c${i === 0 ? " sep" : ""}`, `Quadrant ${i + 1} record`)).join("")}
          </tr>
        </thead>`;
      const body = rows.map((t, idx) => {
        const tenth = idx > 0 && idx % 10 === 0 && sortKey === "rk" ? ' class="tenth"' : "";
        return `<tr${tenth}>
          <td class="n">${t.rk ? t.rk.net : "—"}</td>
          ${cls ? `<td class="n">${clsRank.get(t) ?? ""}</td>` : ""}
          <td class="team"><a href="${teamUrl(t)}">${esc(t.name)}</a></td>
          <td class="c">${esc(t.cls)}</td>
          <td class="c">${esc(t.area)}</td>
          <td class="c">${t.w}-${t.l}</td>
          ${COLS.map((c) => `<td class="n${c.sep ? " sep" : ""}">${t.rk || c.key === "net" ? c.fmt(t) : ""}${t.rk ? rk(c.rk(t)) : ""}</td>`).join("")}
          ${t.q.map((q, i) => `<td class="c${i === 0 ? " sep" : ""}">${q[0] + q[1] ? rec(q) : ""}</td>`).join("")}
        </tr>`;
      }).join("");
      $("#table").innerHTML = `<table class="data">${head}<tbody>${body}</tbody></table>`;
      for (const el of document.querySelectorAll("th.sort")) {
        el.addEventListener("click", () => {
          const k = el.dataset.k;
          if (sortKey === k) sortDesc = !sortDesc;
          else { sortKey = k; const col = COLS.find((c) => c.key === k); sortDesc = col ? col.desc : !(k in natural); }
          const q = new URLSearchParams(location.search);
          q.set("s", sortKey); q.set("o", sortDesc ? "desc" : "asc");
          if (sortKey === "rk" && !sortDesc) { q.delete("s"); q.delete("o"); }
          history.replaceState(null, "", `?${q}`);
          draw();
        });
      }
    }
    if (sortKey === "rk" && !params.get("o")) sortDesc = false;
    const unranked = list.filter((t) => !t.rk).length;
    $("#app").innerHTML = `
      <h1>${esc(title)}</h1>
      <div class="sub"><a href="${url("about")}">how it works</a></div>
      ${classBar(D, cls, (c) => url("index", { c }))}
      <div class="through">${throughLine(D)}${cls ? ` &middot; ${esc(CLASS_NAMES[cls])}: ${list.length} teams` : ""}</div>
      <div class="tablewrap" id="table"></div>
      <p class="center small muted">Rk is the NET rank among all ${D.model.ranked} AHSAA teams with a result.
      ${unranked ? `${unranked} team${unranked > 1 ? "s" : ""} with no reported results yet ${unranked > 1 ? "are" : "is"} listed last.` : ""}
      Small numbers are ranks. Quadrants use the opponent's NET rank and the game site, scaled from the NCAA cut lines.</p>`;
    draw();
    footer(D);
  }

  // ---------- RPI ----------
  const RPI_COLS = [
    { key: "rpi", label: "RPI", get: (t) => t.rpi, desc: true, title: "Ratings Percentage Index: 25% WP + 50% OWP + 25% OOWP" },
    { key: "wp", label: "WP", get: (t) => t.wp, desc: true, title: "Winning percentage (25% of the RPI)" },
    { key: "owp", label: "OWP", get: (t) => t.owp, desc: true, title: "Opponents' winning percentage, not counting games against this team (50%)" },
    { key: "oowp", label: "OOWP", get: (t) => t.oowp, desc: true, title: "Opponents' opponents' winning percentage (25%)" },
  ];
  async function rpiPage() {
    const D = await loadData();
    header(D);
    const cls = params.get("c") || "";
    let sortKey = params.get("s") || "rk";
    let sortDesc = params.get("o") === "desc";
    const title = `${D.season} AHSAA ${D.label} Basketball RPI`;
    document.title = `${title} | ANET Rankings`;
    const list = D.teams.filter((t) => t.cls && (!cls || t.cls === cls));
    const ranked = (t) => !!t.rk?.rpi;
    const clsRank = new Map(list.filter(ranked).sort((x, y) => x.rk.rpi - y.rk.rpi).map((t, i) => [t, i + 1]));
    const sorters = {
      rk: (t) => (ranked(t) ? t.rk.rpi : null),
      team: (t) => t.name.toLowerCase(),
      cls: (t) => ["6A", "5A", "4A", "3A", "2A", "1A", "AA", "A", "Assoc"].indexOf(t.cls) * 100 + (Number(t.area) || 99),
      wl: (t) => (t.w + t.l ? t.w / (t.w + t.l) + t.w / 1000 : null),
      net: (t) => t.rk?.net ?? null,
    };
    for (const c of RPI_COLS) sorters[c.key] = c.get;
    const descFirst = new Set(["wl", ...RPI_COLS.map((c) => c.key)]);

    function draw() {
      const get = sorters[sortKey] || sorters.rk;
      const rows = [...list].sort((x, y) => {
        const a = get(x), b = get(y);
        const na = a === null || a === undefined || !ranked(x), nb = b === null || b === undefined || !ranked(y);
        if (na !== nb) return na ? 1 : -1;
        if (a === b || (na && nb)) return (x.rk?.rpi ?? 1e6) - (y.rk?.rpi ?? 1e6) || x.name.localeCompare(y.name);
        return (a < b ? -1 : 1) * (sortDesc ? -1 : 1);
      });
      const th = (key, label, klass = "", tip = "") =>
        `<th class="sort${sortKey === key ? " on" : ""} ${klass}" data-k="${key}"${tip ? ` title="${esc(tip)}"` : ""}>${label}</th>`;
      const head = `
        <thead><tr>
          ${th("rk", "Rk", "n", "RPI rank among all AHSAA teams")}
          ${cls ? `<th class="n" title="Rank within ${esc(CLASS_NAMES[cls])}">${esc(cls)}</th>` : ""}
          ${th("team", "Team")}
          ${th("cls", "Cls", "c", "Classification")}
          <th class="c" title="Area">Area</th>
          ${th("wl", "W-L", "c")}
          ${RPI_COLS.map((c, i) => th(c.key, c.label, `n${i === 0 ? " sep" : ""}`, c.title)).join("")}
          ${th("net", "NET", "n sep", "NET rank, for comparison")}
        </tr></thead>`;
      const body = rows.map((t, idx) => {
        const tenth = idx > 0 && idx % 10 === 0 && sortKey === "rk" && !sortDesc ? ' class="tenth"' : "";
        return `<tr${tenth}>
          <td class="n">${ranked(t) ? t.rk.rpi : "—"}</td>
          ${cls ? `<td class="n">${clsRank.get(t) ?? ""}</td>` : ""}
          <td class="team"><a href="${teamUrl(t)}">${esc(t.name)}</a></td>
          <td class="c">${esc(t.cls)}</td>
          <td class="c">${esc(t.area)}</td>
          <td class="c">${t.w}-${t.l}</td>
          ${RPI_COLS.map((c, i) => `<td class="n${i === 0 ? " sep" : ""}">${i === 0 ? `<b>${dec4(c.get(t))}</b>` : dec4(c.get(t))}</td>`).join("")}
          <td class="n sep">${t.rk?.net ?? ""}</td>
        </tr>`;
      }).join("");
      $("#table").innerHTML = `<table class="data">${head}<tbody>${body}</tbody></table>`;
      for (const el of document.querySelectorAll("th.sort")) {
        el.addEventListener("click", () => {
          const k = el.dataset.k;
          if (sortKey === k) sortDesc = !sortDesc;
          else { sortKey = k; sortDesc = descFirst.has(k); }
          const q = new URLSearchParams(location.search);
          q.set("s", sortKey); q.set("o", sortDesc ? "desc" : "asc");
          if (sortKey === "rk" && !sortDesc) { q.delete("s"); q.delete("o"); }
          history.replaceState(null, "", `?${q}`);
          draw();
        });
      }
    }
    const unranked = list.filter((t) => !ranked(t)).length;
    $("#app").innerHTML = `
      <h1>${esc(title)}</h1>
      <div class="sub">Straight RPI &middot; <a href="${url("about")}#rpi">how it works</a> &middot; <a href="${url("index", { c: cls })}">NET rankings</a></div>
      ${classBar(D, cls, (c) => url("rpi", { c }))}
      <div class="through">${throughLine(D)}${cls ? ` &middot; ${esc(CLASS_NAMES[cls])}: ${list.length} teams` : ""}</div>
      <div class="tablewrap" id="table"></div>
      <p class="center small muted">RPI = 25% winning percentage (WP) + 50% opponents' winning percentage (OWP) + 25% opponents' opponents' winning percentage (OOWP).
      Every win counts the same, home or away, and the score doesn't matter. Opponents' records leave out their games against the team being rated.
      ${unranked ? `${unranked} team${unranked > 1 ? "s" : ""} with no results yet ${unranked > 1 ? "are" : "is"} listed last.` : ""}</p>`;
    draw();
    footer(D);
  }

  // ---------- team ----------
  async function team() {
    const D = await loadData();
    header(D);
    const t = D.byId.get(params.get("t"));
    if (!t) {
      $("#app").innerHTML = `<h1>Team not found</h1><p class="center">That team has no ${GENDER} varsity games in this season's data. <a href="${url("index")}">Back to rankings</a></p>`;
      footer(D);
      return;
    }
    document.title = `${t.name} ${D.label} Basketball | ANET Rankings`;
    const games = D.games.filter((g) => g.a === t || g.b === t).map((g) => view(g, t));
    const peers = t.cls ? D.ranked.filter((x) => x.cls === t.cls) : [];
    const clsRankOf = (key, desc) => {
      if (!t.rk || !peers.length) return null;
      const v = t[key];
      return 1 + peers.filter((x) => (desc ? x[key] > v : x[key] < v)).length;
    };

    // running record + per-game values
    let w = 0, l = 0;
    const rows = games.map((v) => {
      const g = v.g;
      const q = quad(D, v.opp, v.loc);
      const pr = predict(D, t, v.opp, v.loc);
      if (isFinal(g) && !isCancelled(g)) v.won ? w++ : l++;
      return { ...v, q, pr, after: isFinal(g) && !isCancelled(g) ? `${w}-${l}` : "" };
    });
    const sameArea = (o) => t.cls && o.cls === t.cls && t.area && o.area === t.area;

    const ratingRows = [
      ["NET", sgn(t.net), t.rk?.net, clsRankOf("net", true), "Blend of AdjEM and TVI"],
      ["AdjEM", sgn(t.em), t.rk?.em, clsRankOf("em", true), "Points better than an average AHSAA team, neutral floor"],
      ["AdjO", fx(t.o), t.rk?.o, clsRankOf("o", true), "Points scored per game vs an average defense"],
      ["AdjD", fx(t.d), t.rk?.d, clsRankOf("d", false), "Points allowed per game vs an average offense"],
      ["TVI", dec3(t.tvi), t.rk?.tvi, clsRankOf("tvi", true), "Team Value Index (results only)"],
      ["SOS", sgn(t.sos), t.rk?.sos, clsRankOf("sos", true), "Average AdjEM of opponents"],
      ["Non-area SOS", sgn(t.ncsos), t.rk?.ncsos, null, "Opponents outside the team's area"],
      ["Luck", dec3(t.luck), t.rk?.luck, null, "Win % above what the ratings expected"],
      ["RPI", dec4(t.rpi), t.rk?.rpi, clsRankOf("rpi", true),
        t.rpi === null ? "Straight RPI" : `Straight RPI: win % ${dec4(t.wp)}, opponents ${dec4(t.owp)}, opponents' opponents ${dec4(t.oowp)}`],
    ];
    const played = rows.filter((r) => isFinal(r.g) && !isCancelled(r.g));
    const upcoming = rows.filter((r) => !isFinal(r.g) && !isCancelled(r.g) && r.g.date >= D.today);
    const proj = [t.w + upcoming.reduce((a, r) => a + r.pr.p, 0), t.l + upcoming.reduce((a, r) => a + 1 - r.pr.p, 0)];
    const areaTeams = t.cls && t.area ? D.teams.filter((x) => x.cls === t.cls && x.area === t.area) : [];

    const site = (loc) => (loc > 0 ? "H" : loc < 0 ? "A" : "N");
    const oppCell = (r) => `${r.loc < 0 ? "at " : r.loc === 0 ? "vs. " : ""}${teamLink(r.opp)}${r.opp.cls ? "" : ` <span class="tag" title="Not an AHSAA member">${esc(r.opp.other || r.opp.st || "non-AHSAA")}</span>`}${sameArea(r.opp) ? ' <span class="tag" title="Area game">area</span>' : ""}`;
    const resultCell = (r) => {
      const g = r.g;
      if (isCancelled(g)) return "Cancelled";
      if (isFinal(g)) {
        return `<span class="${r.won ? "w" : "l"}">${r.won ? "W" : "L"}</span> ${scoreText(g, r.ps, r.os)}${srcTag(g)}`;
      }
      if (g.date < D.today) return '<span class="muted">no score reported</span>';
      return "";
    };
    const predCell = (r) => {
      if (isCancelled(r.g)) return "";
      const p = r.pr;
      const fav = p.p >= 0.5;
      const s = `${fav ? "W" : "L"} ${Math.round(Math.max(p.pa, p.pb))}-${Math.round(Math.min(p.pa, p.pb))}`;
      const upset = isFinal(r.g) && ((fav && !r.won) || (!fav && r.won));
      return `${s} <span class="muted">(${pct(p.p)})</span>${upset ? ' <span class="tag up" title="Result went against the prediction">upset</span>' : ""}`;
    };
    const schedule = rows.map((r) => {
      const g = r.g;
      const klass = isCancelled(g) ? "cancel" : isFinal(g) ? "" : g.date < D.today ? "nosc" : "future";
      const val = isFinal(g) && !isCancelled(g) ? tviValue(D, r.opp, r.loc, r.won) : null;
      const note = [g.kind === "T" ? "tournament" : g.kind === "C" ? "classic" : "", g.title].filter(Boolean).join(": ");
      return `<tr class="${klass}">
        <td>${dateLabel(g.date)}</td>
        <td class="team">${oppCell(r)}</td>
        <td class="c" title="${esc(g.venue)}">${site(r.loc)}</td>
        <td>${resultCell(r)}</td>
        <td class="c">${isCancelled(g) ? "" : `Q${r.q}`}</td>
        <td>${predCell(r)}</td>
        <td class="n">${val === null ? "" : dec3(val)}</td>
        <td class="c">${r.after}</td>
        <td class="small muted">${esc(note)}${!isFinal(g) && g.time && !isCancelled(g) ? `${note ? " · " : ""}${esc(g.time)}` : ""}</td>
      </tr>`;
    }).join("");

    const qRow = t.q.map((q, i) => `<td class="c">${rec(q)}</td>`).join("");
    const areaRows = areaTeams
      .sort((x, y) => (y.aw - y.al) - (x.aw - x.al) || (x.rk?.net ?? 1e6) - (y.rk?.net ?? 1e6))
      .map((x) => `<tr${x === t ? ' style="font-weight:bold"' : ""}><td class="team">${teamLink(x)}</td><td class="c">${x.aw}-${x.al}</td><td class="c">${x.w}-${x.l}</td><td class="n">${sgn(x.net)}</td></tr>`).join("");

    const opts = D.teams.filter((x) => x !== t && (x.cls || x.gp)).sort((x, y) => x.name.localeCompare(y.name))
      .map((x) => `<option value="${esc(x.id)}">${esc(x.name)}${x.cls ? ` (${x.cls})` : x.st ? ` (${x.st})` : ""}</option>`).join("");

    $("#app").innerHTML = `
      <div class="teamhead">
        <h1>${t.rk ? `<span class="rank">${t.rk.net}</span>` : ""}${esc(t.name)}</h1>
        <div class="sub">${esc(t.full)} &middot; ${esc(t.city)}${t.st && t.st !== "AL" ? `, ${esc(t.st)}` : ""}</div>
        <div class="sub">${t.cls ? `<a href="${url("index", { c: t.cls })}">${esc(CLASS_NAMES[t.cls])}</a>${t.area ? ` &middot; Area ${esc(t.area)}` : ""}` : `Not an AHSAA member${t.other ? ` (${esc(t.other)})` : ""}: rated only from games against teams in this data`}
          &middot; <b>${t.w}-${t.l}</b>${t.cls && (t.aw + t.al) ? ` (${t.aw}-${t.al} area)` : ""}${t.streak ? ` &middot; streak ${esc(t.streak)}` : ""}</div>
        <div class="sub small muted">${D.label} varsity &middot; ${D.season}</div>
      </div>

      <div class="facts">
        <table class="data">
          <thead><tr><th>Rating</th><th class="n">Value</th><th class="n">Rank</th>${t.cls ? `<th class="n">${esc(t.cls)} Rk</th>` : ""}</tr></thead>
          <tbody>${ratingRows.map(([k, v, r, cr, title]) => `<tr title="${esc(title)}"><td>${k}</td><td class="n">${v}</td><td class="n">${r ?? (!t.cls && k === "NET" ? `<span class="muted" title="Where this team would rank among AHSAA teams">~${t.vr}</span>` : "")}</td>${t.cls ? `<td class="n">${cr ?? ""}</td>` : ""}</tr>`).join("")}</tbody>
        </table>
        <table class="data">
          <thead><tr><th>Record</th><th class="c">W-L</th></tr></thead>
          <tbody>
            <tr><td>Overall</td><td class="c">${t.w}-${t.l}</td></tr>
            ${t.cls ? `<tr><td>Area</td><td class="c">${t.aw}-${t.al}</td></tr>` : ""}
            <tr><td>Home</td><td class="c">${rec(t.home)}</td></tr>
            <tr><td>Away</td><td class="c">${rec(t.road)}</td></tr>
            <tr><td>Neutral</td><td class="c">${rec(t.neut)}</td></tr>
            ${t.q.map((q, i) => `<tr><td>Quadrant ${i + 1}</td><td class="c">${rec(q)}</td></tr>`).join("")}
            <tr><td title="Current record plus win probability of each remaining game">Projected</td><td class="c">${upcoming.length ? `${proj[0].toFixed(1)}-${proj[1].toFixed(1)}` : `${t.w}-${t.l}`}</td></tr>
          </tbody>
        </table>
        ${areaRows ? `<table class="data">
          <thead><tr><th>${esc(t.cls)} Area ${esc(t.area)}</th><th class="c">Area</th><th class="c">All</th><th class="n">NET</th></tr></thead>
          <tbody>${areaRows}</tbody></table>` : ""}
      </div>

      <h2>Schedule &amp; results</h2>
      <div class="tablewrap">
        <table class="data" style="margin:0">
          <thead><tr><th>Date</th><th>Opponent</th><th class="c" title="Home / Away / Neutral">Site</th><th>Result</th><th class="c" title="Quadrant (opponent NET rank + site)">Quad</th><th title="Prediction from current ratings (win probability)">Prediction</th><th class="n" title="TVI value of the result: win (1) or loss (0) minus the share of AHSAA teams expected to win the same game">Value</th><th class="c">Record</th><th>Notes</th></tr></thead>
          <tbody>${schedule || `<tr><td colspan="9" class="center muted">No varsity games found.</td></tr>`}</tbody>
        </table>
      </div>
      <p class="small muted">Predictions use current ratings for every game, including ones already played. "upset" marks results that went against them.
        Small numbers before opponents are their NET rank. MP / SI mark scores filled in from MaxPreps / SI.com when DragonFly had none.</p>

      <h2>Predict a matchup</h2>
      <div class="box">
        <div class="predictor">
          <b>${esc(t.name)}</b>
          <select id="psite"><option value="1">home vs.</option><option value="0" selected>neutral vs.</option><option value="-1">at</option></select>
          <select id="popp">${opts}</select>
        </div>
        <div id="pout"></div>
      </div>`;
    const runPred = () => {
      const o = D.byId.get($("#popp").value);
      const loc = Number($("#psite").value);
      if (!o) return;
      $("#pout").innerHTML = predictionBlock(D, t, o, loc);
    };
    $("#popp").addEventListener("change", runPred);
    $("#psite").addEventListener("change", runPred);
    const next = upcoming[0]?.opp;
    if (next) $("#popp").value = next.id;
    runPred();
    footer(D);
  }

  function predictionBlock(D, a, b, loc) {
    const p = predict(D, a, b, loc);
    const fav = p.p >= 0.5 ? a : b;
    const fp = Math.max(p.p, 1 - p.p);
    const hi = Math.round(Math.max(p.pa, p.pb)), lo = Math.round(Math.min(p.pa, p.pb));
    const spread = Math.abs(p.pa - p.pb);
    const met = D.games.filter((g) => ((g.a === a && g.b === b) || (g.a === b && g.b === a)) && !isCancelled(g));
    const metRows = met.map((g) => {
      const v = view(g, a);
      const res = isFinal(g) ? `${v.won ? `${esc(a.name)} won` : `${esc(b.name)} won`}${v.ps !== null ? ` ${Math.max(v.ps, v.os)}-${Math.min(v.ps, v.os)}` : g.ff ? " (forfeit)" : " (no score)"}${srcTag(g)}` : g.date >= D.today ? "scheduled" : "no score reported";
      return `<li>${dateLabel(g.date)}: ${v.loc > 0 ? `${esc(a.name)} home` : v.loc < 0 ? `${esc(b.name)} home` : "neutral site"}, ${res}</li>`;
    }).join("");
    return `
      <div class="result-line"><b>${esc(fav.name)}</b> by ${spread.toFixed(1)} &middot; ${esc(a.name)} ${Math.round(p.pa)}, ${esc(b.name)} ${Math.round(p.pb)}</div>
      <div class="center">${esc(fav.name)} win probability <b>${pct(fp)}</b></div>
      <div class="bar" title="${esc(a.name)} ${pct(p.p)}"><span style="width:${(p.p * 100).toFixed(1)}%"></span></div>
      <div class="center small muted">${esc(a.name)} ${pct(p.p)} &larr;&rarr; ${pct(1 - p.p)} ${esc(b.name)} &middot; predicted ${hi}-${lo}</div>
      ${metRows ? `<p class="small"><b>This season:</b></p><ul class="small">${metRows}</ul>` : ""}`;
  }

  // ---------- games (daily scoreboard + predictions) ----------
  async function gamesPage() {
    const D = await loadData();
    header(D);
    const dates = [...new Set(D.games.filter((g) => !isCancelled(g)).map((g) => g.date))].sort();
    let day = params.get("d");
    if (!day || !dates.includes(day)) {
      day = dates.find((d) => d >= D.today) || dates[dates.length - 1] || D.today;
      if (params.get("d") && !dates.includes(params.get("d"))) day = params.get("d");
    }
    const cls = params.get("c") || "";
    const prev = [...dates].reverse().find((d) => d < day);
    const next = dates.find((d) => d > day);
    const list = D.games.filter((g) => g.date === day && !isCancelled(g) && (!cls || g.a.cls === cls || g.b.cls === cls));
    const quality = (g) => (netRank(g.a) + netRank(g.b)) / 2;
    list.sort((x, y) => quality(x) - quality(y));
    let right = 0, done = 0;
    const rows = list.map((g) => {
      // show the home team second, KenPom/FanMatch style
      const flip = g.loc > 0;
      const A = flip ? g.b : g.a, B = flip ? g.a : g.b;
      const loc = flip ? -g.loc : g.loc; // from A's view
      const pr = predict(D, A, B, loc);
      const favA = pr.p >= 0.5;
      const fav = favA ? A : B;
      const v = view(g, A);
      let result = "";
      let upset = false;
      if (isFinal(g)) {
        const winner = v.won ? A : B;
        result = `${esc(winner.name)} ${v.ps !== null ? `${Math.max(v.ps, v.os)}-${Math.min(v.ps, v.os)}` : g.ff ? "(forfeit)" : "(no score)"}${srcTag(g)}`;
        upset = winner !== fav;
        done++; if (!upset) right++;
      } else if (day < D.today) result = '<span class="muted">no score reported</span>';
      const note = [g.kind === "T" ? "tournament" : g.kind === "C" ? "classic" : "", g.title].filter(Boolean).join(": ");
      return `<tr>
        <td>${esc(g.time || "")}</td>
        <td class="team">${teamLink(A)}${A.cls ? ` <span class="small muted">${esc(A.cls)}</span>` : ` <span class="tag">${esc(A.other || A.st)}</span>`}
          ${loc < 0 ? "at" : "vs."} ${teamLink(B)}${B.cls ? ` <span class="small muted">${esc(B.cls)}</span>` : ` <span class="tag">${esc(B.other || B.st)}</span>`}</td>
        <td>${esc(fav.name)} ${Math.round(Math.max(pr.pa, pr.pb))}-${Math.round(Math.min(pr.pa, pr.pb))} <span class="muted">(${pct(Math.max(pr.p, 1 - pr.p))})</span></td>
        <td>${result}${upset ? ' <span class="tag up">upset</span>' : ""}</td>
        <td class="small muted">${esc(note)}${g.venue ? `${note ? " · " : ""}${esc(g.venue)}` : ""}</td>
      </tr>`;
    }).join("");
    document.title = `${D.label} games ${day} | ANET Rankings`;
    $("#app").innerHTML = `
      <h1>${D.label} Games: ${dateLabel(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</h1>
      <div class="sub">${prev ? `<a href="${url("games", { d: prev, c: cls })}">&laquo; ${dateLabel(prev)}</a>` : ""}
        &nbsp;|&nbsp; <a href="${url("games", { c: cls })}">today</a> &nbsp;|&nbsp;
        ${next ? `<a href="${url("games", { d: next, c: cls })}">${dateLabel(next)} &raquo;</a>` : ""}
        &nbsp; <input type="date" id="pick" value="${day}" min="${dates[0] || ""}" max="${dates[dates.length - 1] || ""}"></div>
      ${classBar(D, cls, (c) => url("games", { d: day, c }))}
      <div class="through">${list.length} game${list.length === 1 ? "" : "s"}${done ? ` &middot; ratings picked ${right} of ${done} winners (${pct(right / done)})` : ""}</div>
      <div class="tablewrap"><table class="data">
        <thead><tr><th>Time</th><th>Game (home team second)</th><th>Prediction</th><th>Result</th><th>Notes</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="5" class="center muted">No varsity games on this date.</td></tr>`}</tbody>
      </table></div>
      <p class="center small muted">Games are listed best matchup first (average NET rank of the two teams). Predictions use current ratings, so for past games they include that game's result.</p>`;
    $("#pick").addEventListener("change", (e) => { if (e.target.value) location.href = url("games", { d: e.target.value, c: cls }); });
    footer(D);
  }

  // ---------- matchup ----------
  async function matchup() {
    const D = await loadData();
    header(D);
    document.title = `Matchup predictor | ANET Rankings`;
    const teams = D.teams.filter((x) => x.cls || x.gp).sort((x, y) => x.name.localeCompare(y.name));
    const opt = (sel) => teams.map((x) => `<option value="${esc(x.id)}"${x.id === sel ? " selected" : ""}>${esc(x.name)}${x.cls ? ` (${x.cls})` : x.st ? ` (${x.st})` : ""}</option>`).join("");
    const a0 = D.byId.get(params.get("a")) || D.ranked[0];
    const b0 = D.byId.get(params.get("b")) || D.ranked[1];
    $("#app").innerHTML = `
      <h1>${D.label} Matchup Predictor</h1>
      <div class="box" style="max-width:760px;margin:12px auto">
        <div class="predictor">
          <select id="ma">${opt(a0?.id)}</select>
          <select id="ms"><option value="1">home vs.</option><option value="0">neutral vs.</option><option value="-1">at</option></select>
          <select id="mb">${opt(b0?.id)}</select>
        </div>
        <div id="mout"></div>
      </div>
      <div class="tablewrap" id="mcomp"></div>`;
    $("#ms").value = params.get("s") ?? "0";
    const run = () => {
      const a = D.byId.get($("#ma").value), b = D.byId.get($("#mb").value);
      const loc = Number($("#ms").value);
      if (!a || !b) return;
      history.replaceState(null, "", url("matchup", { a: a.id, b: b.id, s: String(loc) }));
      if (a === b) { $("#mout").innerHTML = '<p class="center">Pick two different teams.</p>'; $("#mcomp").innerHTML = ""; return; }
      $("#mout").innerHTML = predictionBlock(D, a, b, loc);
      const line = (label, f, better) => {
        const va = f(a), vb = f(b);
        const ba = better === null ? false : better ? va > vb : va < vb;
        const bb = better === null ? false : better ? vb > va : vb < va;
        return `<tr><td class="n"${ba ? ' style="font-weight:bold"' : ""}>${label[0](a)}</td><td class="c">${label[1]}</td><td${bb ? ' style="font-weight:bold"' : ""}>${label[0](b)}</td></tr>`;
      };
      const rkOr = (t, k) => (t.rk ? rk(t.rk[k]) : "");
      $("#mcomp").innerHTML = `<table class="data" style="margin:10px auto">
        <thead><tr><th class="n"><a href="${teamUrl(a)}">${esc(a.name)}</a></th><th class="c"></th><th><a href="${teamUrl(b)}">${esc(b.name)}</a></th></tr></thead>
        <tbody>
          ${line([(t) => (t.rk ? `#${t.rk.net}` : `~${t.vr}`), "NET rank"], (t) => -netRank(t), true)}
          ${line([(t) => esc(t.cls ? `${t.cls}${t.area ? `, Area ${t.area}` : ""}` : t.other || t.st), "Class"], () => 0, null)}
          ${line([(t) => `${t.w}-${t.l}`, "Record"], (t) => (t.w + t.l ? t.w / (t.w + t.l) : 0), true)}
          ${line([(t) => sgn(t.em) + rkOr(t, "em"), "AdjEM"], (t) => t.em, true)}
          ${line([(t) => fx(t.o) + rkOr(t, "o"), "AdjO"], (t) => t.o, true)}
          ${line([(t) => fx(t.d) + rkOr(t, "d"), "AdjD"], (t) => t.d, false)}
          ${line([(t) => dec3(t.tvi) + rkOr(t, "tvi"), "TVI"], (t) => t.tvi, true)}
          ${line([(t) => sgn(t.sos) + rkOr(t, "sos"), "SOS"], (t) => t.sos, true)}
          ${line([(t) => t.q.map(rec).join(" / "), "Q1/Q2/Q3/Q4"], () => 0, null)}
        </tbody></table>`;
    };
    for (const id of ["#ma", "#mb", "#ms"]) $(id).addEventListener("change", run);
    run();
    footer(D);
  }

  // ---------- about ----------
  async function about() {
    let D = null;
    try { D = await loadData(); } catch {}
    header(D);
    if (D) {
      const m = D.model, s = D.sources;
      const q = m.quads;
      $("#live").innerHTML = `
        <p>Current ${D.label.toLowerCase()} numbers (${esc(D.season)}, through ${D.through ? dateLabel(D.through, { month: "long", day: "numeric" }) : "—"}):</p>
        <ul>
          <li>${m.games.toLocaleString()} scored varsity games (${s.dragonfly.toLocaleString()} from DragonFly, ${s.maxpreps} from MaxPreps, ${s.si} from SI.com);
            ${s.unscored} past games still have no score from any source.</li>
          <li>${m.ranked} AHSAA teams ranked. Home-court advantage is worth <b>${m.hca.toFixed(1)}</b> points; an average game produces ${m.mu.toFixed(1)} points per team.</li>
          <li>Prediction error: typical miss of <b>${m.sigma.toFixed(1)}</b> points on the final margin${m.holdout ? `. Rated only on games before ${dateLabel(m.holdout.from, { month: "short", day: "numeric" })}, the model then picked <b>${pct(m.holdout.correct)}</b> of the ${m.holdout.games} winners since` : ""}.</li>
          <li>When MaxPreps or SI.com also had a game DragonFly had already scored, the scores matched ${pct(s.extAgree / Math.max(1, s.extAgree + s.extConflict))} of the time.</li>
        </ul>
        <table class="data"><thead><tr><th>Quadrant</th><th class="c">Home</th><th class="c">Neutral</th><th class="c">Away</th></tr></thead><tbody>
          <tr><td>Quadrant 1</td><td class="c">1-${q.H[0]}</td><td class="c">1-${q.N[0]}</td><td class="c">1-${q.A[0]}</td></tr>
          <tr><td>Quadrant 2</td><td class="c">${q.H[0] + 1}-${q.H[1]}</td><td class="c">${q.N[0] + 1}-${q.N[1]}</td><td class="c">${q.A[0] + 1}-${q.A[1]}</td></tr>
          <tr><td>Quadrant 3</td><td class="c">${q.H[1] + 1}-${q.H[2]}</td><td class="c">${q.N[1] + 1}-${q.N[2]}</td><td class="c">${q.A[1] + 1}-${q.A[2]}</td></tr>
          <tr><td>Quadrant 4</td><td class="c">${q.H[2] + 1}+</td><td class="c">${q.N[2] + 1}+</td><td class="c">${q.A[2] + 1}+</td></tr>
        </tbody></table>`;
    }
    footer(D);
  }

  const pages = { rankings, rpi: rpiPage, team, games: gamesPage, matchup, about };
  (pages[PAGE] || rankings)().catch((e) => {
    console.error(e);
    header(null);
    $("#app").innerHTML = `<h1>Something went wrong</h1><p class="center">${esc(e.message)}</p>`;
  });
})();
