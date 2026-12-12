/* ANET Rankings admin: fix classes/areas and game results. Changes are saved to
   data/overrides.json (via /api/overrides) and applied on the next ratings rebuild. */
(() => {
  "use strict";
  const API = "/api/overrides";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const CLASSES = ["6A", "5A", "4A", "3A", "2A", "1A", "AA", "A"];
  const CLASS_NAMES = { "6A": "6A", "5A": "5A", "4A": "4A", "3A": "3A", "2A": "2A", "1A": "1A", AA: "Private AA", A: "Private A", Assoc: "Associate" };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  const gameKey = (date, a, b) => `${date}|${[a, b].sort().join("|")}`;
  const dateLabel = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }); };
  const srcName = { d: "DragonFly", m: "MaxPreps", s: "SI.com", o: "correction", x: "cancelled", r: "removed", "": "no score", add: "added here", maxpreps: "MaxPreps", si: "SI.com" };

  let PW = sessionStorage.getItem("anet-pw") || localStorage.getItem("anet-pw") || "";
  const S = {
    saved: null, draft: null, sha: null,
    data: {}, review: {}, schools: new Map(),
    tab: "areas", cls: "5A", sel: null, gender: "boys", team: null, q: "",
    saveMsg: "", polling: null,
  };

  async function api(action, extra = {}) {
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: PW, action, ...extra }) });
    const body = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }));
    if (!res.ok) throw Object.assign(new Error(body.error || res.statusText), { status: res.status });
    return body;
  }

  // ---------------------------------------------------------------- login
  function loginView(msg = "") {
    $("#logout").hidden = true;
    $("#admin").innerHTML = `
      <h1>Admin</h1>
      <form id="login" class="box" style="max-width:360px;margin:16px auto;text-align:center">
        <p>Enter the admin password.</p>
        <p><input type="password" id="pw" autocomplete="current-password" style="font:inherit;padding:4px;width:220px" autofocus></p>
        <p class="small"><label><input type="checkbox" id="remember"> remember on this device</label></p>
        <p><button type="submit">Log in</button></p>
        ${msg ? `<p class="l">${esc(msg)}</p>` : ""}
      </form>`;
    $("#login").addEventListener("submit", async (e) => {
      e.preventDefault();
      PW = $("#pw").value;
      try {
        await api("login");
        sessionStorage.setItem("anet-pw", PW);
        if ($("#remember").checked) localStorage.setItem("anet-pw", PW);
        await init();
      } catch (err) {
        loginView(err.status === 401 ? "Wrong password." : err.message);
      }
    });
  }

  // ---------------------------------------------------------------- data
  async function init() {
    $("#admin").innerHTML = '<p class="center muted" style="margin-top:40px">Loading&hellip;</p>';
    let loaded;
    try {
      const get = (f) => fetch(`data/${f}`, { cache: "no-store" }).then((r) => r.json());
      const [o, boys, girls, review] = await Promise.all([api("load"), get("boys.json"), get("girls.json"), get("review.json").catch(() => ({}))]);
      loaded = { o, boys, girls, review };
    } catch (err) {
      if (err.status === 401) return loginView("Please log in again.");
      $("#admin").innerHTML = `<h1>Admin</h1><div class="box" style="max-width:700px;margin:auto"><p class="l">${esc(err.message)}</p>
        <p class="small">Saving needs two environment variables in Vercel (Project &rarr; Settings &rarr; Environment Variables):
        <code>ADMIN_PASSWORD</code> and <code>GITHUB_TOKEN</code> (a fine-grained token with Contents: read &amp; write on this repo). See the README.</p></div>`;
      return;
    }
    $("#logout").hidden = false;
    S.saved = loaded.o.overrides;
    S.sha = loaded.o.sha;
    S.draft = clone(S.saved);
    S.data = { boys: prep(loaded.boys), girls: prep(loaded.girls) };
    S.review = loaded.review || {};
    buildSchools();
    render();
  }

  function prep(D) {
    D.teams.forEach((t, i) => { t.i = i; });
    D.byCode = new Map(D.teams.map((t) => [t.code, t]));
    D.games = D.games.map((g) => ({
      date: g[0], time: g[1], a: D.teams[g[2]], b: D.teams[g[3]], loc: g[4], sa: g[5], sb: g[6], win: g[7],
      src: g[8], kind: g[9], title: g[10], venue: g[11], ff: !!g[12], orig: g[13] || null,
    }));
    for (const g of D.games) g.key = gameKey(g.date, g.a.code, g.b.code);
    return D;
  }

  function buildSchools() {
    S.schools = new Map();
    for (const gender of ["boys", "girls"]) {
      for (const t of S.data[gender].teams) {
        if (!t.code) continue;
        let s = S.schools.get(t.code);
        if (!s) {
          s = {
            code: t.code, full: t.full, city: t.city, st: t.st,
            origName: t.df ? t.df[2] : t.name,
            orig: t.df ? { cls: t.df[0], area: t.df[1] || "" } : { cls: t.cls, area: t.area || "" },
            teams: {},
          };
          S.schools.set(t.code, s);
        }
        s.teams[gender] = t;
      }
    }
  }

  // effective class / area / name with unsaved edits
  function eff(s) {
    const o = S.draft.schools[s.code] || {};
    const cls = o.cls !== undefined ? (o.cls === "none" ? null : o.cls) : s.orig.cls;
    const area = cls ? (o.area !== undefined ? o.area : s.orig.area) : "";
    return { cls, area, name: o.name || s.origName };
  }
  const schoolChanged = (code) => !!S.draft.schools[code];

  function setSchool(code, cls, area) {
    const s = S.schools.get(code);
    const cur = { ...(S.draft.schools[code] || {}) };
    if (cls === s.orig.cls && (area || "") === (s.orig.area || "")) { delete cur.cls; delete cur.area; }
    else { cur.cls = cls === null ? "none" : cls; cur.area = cls === null ? "" : area || ""; }
    finishSchool(code, cur);
  }
  function finishSchool(code, cur) {
    const s = S.schools.get(code);
    if (cur.cls === undefined && cur.area === undefined && !cur.name) { delete S.draft.schools[code]; return; }
    cur.school = s.full;
    S.draft.schools[code] = cur;
  }

  // ---------------------------------------------------------------- games helpers
  function baseOf(g) {
    if (g.orig) return { sa: g.orig[0] === "" ? null : g.orig[0], sb: g.orig[1] === "" ? null : g.orig[1], win: g.orig[2], src: g.orig[3], loc: g.orig[4] };
    return { sa: g.sa, sb: g.sb, win: g.win, src: g.src, loc: g.loc };
  }
  function effGame(gender, g) {
    const base = baseOf(g);
    const o = S.draft.games[gender][g.key];
    const r = { ...base, edited: !!o, removed: false, ok: false };
    if (!o) return r;
    if (o.remove) return { ...r, removed: true };
    if (o.ok) r.ok = true;
    if (o.home !== undefined) r.loc = o.home === "neutral" ? 0 : o.home === g.a.code ? 1 : -1;
    if (o.score) { r.sa = o.score[g.a.code]; r.sb = o.score[g.b.code]; r.win = r.sa > r.sb ? 1 : 2; r.src = "o"; }
    else if (o.winner) { r.sa = r.sb = null; r.win = o.winner === g.a.code ? 1 : 2; r.src = "o"; }
    return r;
  }
  function resultText(g, r, me) {
    if (r.removed) return "removed";
    if (r.src === "x") return "cancelled";
    if (!r.win) return g.date < today ? "no score" : "upcoming";
    const meIsA = !me || g.a === me;
    const won = (r.win === 1) === meIsA;
    const ps = meIsA ? r.sa : r.sb, os = meIsA ? r.sb : r.sa;
    if (!me) return `${esc((r.win === 1 ? g.a : g.b).name)} ${ps === null ? "(no score)" : `${Math.max(r.sa, r.sb)}-${Math.min(r.sa, r.sb)}`}`;
    return `<span class="${won ? "w" : "l"}">${won ? "W" : "L"}</span> ${ps === null ? "(no score)" : `${ps}-${os}`}`;
  }
  function setGame(gender, g, o) {
    const games = S.draft.games[gender];
    if (!o || !Object.keys(o).length) { delete games[g.key]; return; }
    games[g.key] = { ...o, teams: `${g.a.name} vs ${g.b.name}` };
  }

  // ---------------------------------------------------------------- change tracking / saving
  function diffCount() {
    let n = 0;
    const cmp = (a, b) => {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) n++;
    };
    cmp(S.saved.schools, S.draft.schools);
    for (const g of ["boys", "girls"]) cmp(S.saved.games[g] || {}, S.draft.games[g] || {});
    return n;
  }
  function saveBar() {
    const n = diffCount();
    return `<div class="savebar">
      <span>${n ? `<b>${n}</b> unsaved change${n === 1 ? "" : "s"}` : "No unsaved changes"}</span>
      <button id="save" ${n ? "" : "disabled"}>Save &amp; rebuild ratings</button>
      <button id="discard" ${n ? "" : "disabled"}>Discard</button>
      <span id="savemsg" class="small">${S.saveMsg}</span>
      <button id="pull" class="pull" title="Download new scores from DragonFly, MaxPreps and SI.com and rebuild the ratings">Pull scores now</button>
    </div>`;
  }
  function bindBar() {
    $("#save").onclick = save;
    $("#discard").onclick = () => { if (confirm("Discard all unsaved changes?")) { S.draft = clone(S.saved); render(); } };
    $("#pull").onclick = pull;
  }
  async function pull() {
    $("#pull").disabled = true;
    S.saveMsg = "Starting a score pull&hellip;";
    $("#savemsg").innerHTML = S.saveMsg;
    try {
      const r = await api("refresh");
      if (r.started) {
        S.saveMsg = "Score pull started&hellip;";
        pollStatus(Date.now(), "Pulling scores");
      } else {
        S.saveMsg = `An update is already running${r.url ? ` (<a href="${esc(r.url)}" target="_blank" rel="noopener">watch</a>)` : ""}.`;
        pollStatus(0, "Pulling scores");
      }
    } catch (err) {
      if (err.status === 401) return loginView("Please log in again.");
      S.saveMsg = `<span class="l">${esc(err.message)}</span>`;
    }
    const el = $("#savemsg");
    if (el) el.innerHTML = S.saveMsg;
    const b = $("#pull");
    if (b) b.disabled = false;
  }
  async function save() {
    $("#save").disabled = true;
    S.saveMsg = "Saving&hellip;";
    $("#savemsg").innerHTML = S.saveMsg;
    try {
      const r = await api("save", { overrides: S.draft, sha: S.sha });
      S.sha = r.sha;
      S.saved = clone(S.draft);
      S.saveMsg = `Saved${r.commit ? ` (<a href="${esc(r.commit)}" target="_blank" rel="noopener">commit</a>)` : ""}. Rebuilding ratings&hellip;`;
      pollStatus(Date.now(), "Saved. Rebuilding ratings");
    } catch (err) {
      S.saveMsg = `<span class="l">${esc(err.message)}</span>`;
      if (err.status === 401) return loginView("Please log in again.");
    }
    render();
  }
  // follow the GitHub workflow run that started at or after `since` (ms; 0 = the latest run)
  function pollStatus(since, doing) {
    clearInterval(S.polling);
    let tries = 0;
    const tick = async () => {
      if (++tries > 60) { clearInterval(S.polling); return; }
      try {
        const st = await api("status");
        if (!st.available) {
          S.saveMsg = `${doing} on GitHub. The site updates in a few minutes.`;
          clearInterval(S.polling);
        } else if (st.status === "none" || (st.created && Date.parse(st.created) < since - 5000)) {
          S.saveMsg = `${doing}: waiting for GitHub to start&hellip;`;
        } else if (st.status === "completed") {
          S.saveMsg = st.conclusion === "success"
            ? `Rebuilt &check; ${st.local ? "Reload the site to see it." : "Live once Vercel finishes deploying (about a minute)."}`
            : `<span class="l">Rebuild ${esc(st.conclusion)}.</span>${st.url ? ` <a href="${esc(st.url)}" target="_blank" rel="noopener">details</a>` : ""}`;
          clearInterval(S.polling);
        } else {
          S.saveMsg = `${doing} (${esc(st.status.replace("_", " "))})&hellip;${st.url ? ` <a href="${esc(st.url)}" target="_blank" rel="noopener">watch</a>` : ""}`;
        }
        const el = $("#savemsg");
        if (el) el.innerHTML = S.saveMsg;
      } catch { /* keep polling */ }
    };
    S.polling = setInterval(tick, 10000);
    setTimeout(tick, 3000);
  }

  // ---------------------------------------------------------------- layout
  function render() {
    const tabs = [["areas", "Classes & Areas"], ["games", "Games"], ["review", "Review"], ["edits", "All edits"]];
    $("#admin").innerHTML = `
      ${saveBar()}
      <div class="tabs">${tabs.map(([k, l]) => `<a href="#" data-tab="${k}" class="${S.tab === k ? "on" : ""}">${l}</a>`).join("")}</div>
      <div id="tab"></div>`;
    bindBar();
    for (const a of $$(".tabs a")) a.onclick = (e) => { e.preventDefault(); S.tab = a.dataset.tab; S.sel = null; render(); };
    ({ areas: areasTab, games: gamesTab, review: reviewTab, edits: editsTab })[S.tab]();
  }
  const refreshBar = () => { const n = $(".savebar"); if (n) { n.outerHTML = saveBar(); bindBar(); } };
  const genderBar = () => `<span class="gtoggle"><a href="#" data-g="boys" class="${S.gender === "boys" ? "on" : ""}">Boys</a><a href="#" data-g="girls" class="${S.gender === "girls" ? "on" : ""}">Girls</a></span>`;
  function bindGender(rerender) {
    for (const a of $$("[data-g]")) a.onclick = (e) => { e.preventDefault(); S.gender = a.dataset.g; S.team = S.team && S.data[S.gender].byCode.get(S.team.code); rerender(); };
  }

  // ---------------------------------------------------------------- classes & areas
  function card(s) {
    const e = eff(s);
    const changed = schoolChanged(s.code);
    const o = s.orig;
    const title = `${s.full}, ${s.city}${changed ? ` | DragonFly: ${o.cls ? `${o.cls}${o.area ? ` Area ${o.area}` : ""}` : "not ranked"}${S.draft.schools[s.code]?.name ? `, named "${s.origName}"` : ""}` : ""}`;
    return `<div class="card${changed ? " chg" : ""}${S.sel === s.code ? " sel" : ""}" draggable="true" data-code="${esc(s.code)}" title="${esc(title)}">
      <span class="nm">${esc(e.name)}</span> <span class="ct">${esc(s.city)}</span>
      <button class="ic" data-act="rename" title="Rename">&#9998;</button>${changed ? '<button class="ic" data-act="reset" title="Undo: back to DragonFly">&#8634;</button>' : ""}
    </div>`;
  }
  function areasTab() {
    $("#tab").innerHTML = `
      <div class="classbar">${CLASSES.map((c) => `<a href="#" data-cls="${c}" class="${S.cls === c ? "on" : ""}">${CLASS_NAMES[c]}</a>`).join("")}</div>
      <p class="center small muted">Drag a school into the right area. On a phone: tap a school, then tap <b>Move here</b> on an area. Yellow = changed from DragonFly; &#8634; undoes it.
        To move a school from another class, find it with the search box. Applies to boys and girls.</p>
      <div class="adm-grid${S.sel ? " has-sel" : ""}" id="board">
        <div class="adm-side">
          <input type="search" id="find" placeholder="Find any school" value="${esc(S.q)}" autocomplete="off">
          <div class="zone results" id="results"></div>
          <div class="zone" data-cls="none" data-area=""><div class="zh">Not ranked <button class="mv" data-act="movehere">Move here</button></div>
            <div class="small muted">Drop a school here to take it out of the rankings.</div>${[...S.schools.values()].filter((s) => !eff(s).cls && s.orig.cls).map(card).join("")}</div>
        </div>
        <div class="adm-areas" id="zones"></div>
      </div>`;
    for (const a of $$(".classbar a")) a.onclick = (e) => { e.preventDefault(); S.cls = a.dataset.cls; areasTab(); };
    drawZones();
    drawResults();
    $("#find").addEventListener("input", (e) => { S.q = e.target.value; drawResults(); });
    bindBoard($("#board"));
  }
  function drawZones() {
    const cls = S.cls;
    const members = [...S.schools.values()].filter((s) => eff(s).cls === cls);
    const areas = new Set(Array.from({ length: cls === "6A" ? 8 : 16 }, (_, i) => String(i + 1)));
    for (const s of members) areas.add(eff(s).area || "");
    areas.add("");
    const order = (a) => (a === "" ? 1e9 : Number(a) || 1e8);
    const list = [...areas].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    $("#zones").innerHTML = list.map((area) => {
      const inArea = members.filter((s) => (eff(s).area || "") === area).sort((x, y) => eff(x).name.localeCompare(eff(y).name));
      return `<div class="zone${inArea.length ? "" : " empty"}" data-cls="${cls}" data-area="${esc(area)}">
        <div class="zh">${area ? `Area ${esc(area)}` : "No area"} <span class="cnt">${inArea.length}</span> <button class="mv" data-act="movehere">Move here</button></div>
        ${inArea.map(card).join("")}
      </div>`;
    }).join("") + `<p class="small muted" style="grid-column:1/-1">${members.length} schools in ${CLASS_NAMES[cls]}.</p>`;
  }
  function drawResults() {
    const q = S.q.trim().toLowerCase();
    const el = $("#results");
    if (q.length < 2) { el.innerHTML = '<div class="small muted">Type 2+ letters to find a school.</div>'; return; }
    const hits = [...S.schools.values()]
      .filter((s) => (s.st === "AL" || s.orig.cls) && `${eff(s).name} ${s.full} ${s.city}`.toLowerCase().includes(q))
      .slice(0, 25);
    el.innerHTML = hits.length
      ? hits.map((s) => { const e = eff(s); return `<div class="small muted">${e.cls ? `${CLASS_NAMES[e.cls]}${e.area ? ` · Area ${esc(e.area)}` : ""}` : "not ranked"}</div>${card(s)}`; }).join("")
      : '<div class="small muted">No match.</div>';
  }
  function move(code, cls, area) {
    setSchool(code, cls === "none" ? null : cls, cls === "none" ? "" : area);
    S.sel = null;
    areasTab();
    refreshBar();
  }
  function bindBoard(board) {
    board.addEventListener("dragstart", (e) => {
      const c = e.target.closest?.(".card");
      if (!c) return;
      e.dataTransfer.setData("text/plain", c.dataset.code);
      e.dataTransfer.effectAllowed = "move";
    });
    board.addEventListener("dragover", (e) => {
      const z = e.target.closest?.(".zone[data-cls]");
      if (!z) return;
      e.preventDefault();
      z.classList.add("over");
    });
    board.addEventListener("dragleave", (e) => { e.target.closest?.(".zone")?.classList.remove("over"); });
    board.addEventListener("drop", (e) => {
      const z = e.target.closest?.(".zone[data-cls]");
      if (!z) return;
      e.preventDefault();
      const code = e.dataTransfer.getData("text/plain");
      if (code && S.schools.has(code)) move(code, z.dataset.cls, z.dataset.area);
    });
    board.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-act]");
      const c = e.target.closest(".card");
      if (btn?.dataset.act === "movehere") {
        const z = btn.closest(".zone");
        if (S.sel) move(S.sel, z.dataset.cls, z.dataset.area);
        return;
      }
      if (btn?.dataset.act === "reset" && c) {
        const cur = { ...(S.draft.schools[c.dataset.code] || {}) };
        delete cur.cls; delete cur.area; delete cur.name;
        finishSchool(c.dataset.code, cur);
        areasTab(); refreshBar();
        return;
      }
      if (btn?.dataset.act === "rename" && c) {
        const s = S.schools.get(c.dataset.code);
        const n = prompt(`Display name for ${s.full} (leave blank for "${s.origName}"):`, eff(s).name);
        if (n === null) return;
        const cur = { ...(S.draft.schools[s.code] || {}) };
        if (n.trim() && n.trim() !== s.origName) cur.name = n.trim(); else delete cur.name;
        finishSchool(s.code, cur);
        areasTab(); refreshBar();
        return;
      }
      if (c) {
        S.sel = S.sel === c.dataset.code ? null : c.dataset.code;
        board.classList.toggle("has-sel", !!S.sel);
        for (const x of $$(".card", board)) x.classList.toggle("sel", x.dataset.code === S.sel);
      }
    });
  }

  // ---------------------------------------------------------------- games
  function gamesTab() {
    const D = S.data[S.gender];
    const teams = D.teams.filter((t) => t.cls || t.gp).sort((x, y) => x.name.localeCompare(y.name));
    $("#tab").innerHTML = `
      <div class="center" style="margin:10px 0">${genderBar()}
        <input type="search" id="teampick" list="teamopts" placeholder="Pick a team" value="${esc(S.team?.name || "")}" autocomplete="off" style="font:inherit;padding:3px 8px;width:260px">
        <datalist id="teamopts">${teams.map((t) => `<option value="${esc(t.name)}">${esc(t.cls || t.st)}</option>`).join("")}</datalist></div>
      <div id="teamgames"></div>`;
    bindGender(gamesTab);
    const pick = () => {
      const v = $("#teampick").value.trim().toLowerCase();
      const t = teams.find((x) => x.name.toLowerCase() === v);
      if (t && t !== S.team) { S.team = t; drawTeamGames(); }
    };
    $("#teampick").addEventListener("change", pick);
    $("#teampick").addEventListener("input", pick);
    drawTeamGames();
  }
  function rowInputs(g, r, me) {
    const meIsA = g.a === me;
    const future = g.date > today;
    const ps = meIsA ? r.sa : r.sb, os = meIsA ? r.sb : r.sa;
    const myLoc = meIsA ? r.loc : -r.loc;
    const resOnly = r.win && ps === null ? ((r.win === 1) === meIsA ? "W" : "L") : "";
    return `
      <span${future ? ' hidden' : ""}><input type="number" class="s1" min="0" max="200" value="${ps ?? ""}" aria-label="${esc(me.name)} score"> -
      <input type="number" class="s2" min="0" max="200" value="${os ?? ""}" aria-label="opponent score">
      <select class="res" title="Result without a score"><option value=""></option><option ${resOnly === "W" ? "selected" : ""}>W</option><option ${resOnly === "L" ? "selected" : ""}>L</option></select></span>
      <select class="site" title="Site"><option value="H" ${myLoc > 0 ? "selected" : ""}>Home</option><option value="A" ${myLoc < 0 ? "selected" : ""}>Away</option><option value="N" ${myLoc === 0 ? "selected" : ""}>Neutral</option></select>
      <label class="small"><input type="checkbox" class="rm" ${r.removed ? "checked" : ""}> remove</label>`;
  }
  // read a row's inputs into an override (relative to the source values)
  function readRow(tr, gender, g, me) {
    const meIsA = g.a === me;
    const base = baseOf(g);
    const int = (v) => (v === "" ? null : Number.parseInt(v, 10));
    const s1 = int($(".s1", tr).value), s2 = int($(".s2", tr).value);
    const res = $(".res", tr).value, site = $(".site", tr).value, rm = $(".rm", tr).checked;
    const prev = S.draft.games[gender][g.key] || {};
    const o = {};
    if (rm) o.remove = true;
    else {
      if (s1 !== null && s2 !== null && s1 !== s2 && s1 >= 0 && s2 >= 0 && s1 <= 200 && s2 <= 200) {
        const sa = meIsA ? s1 : s2, sb = meIsA ? s2 : s1;
        if (base.src === "add" || base.sa !== sa || base.sb !== sb) o.score = { [g.a.code]: sa, [g.b.code]: sb };
      } else if (res && (s1 === null || s2 === null)) {
        const winA = (res === "W") === meIsA;
        if (base.src === "add" || base.sa !== null || base.win !== (winA ? 1 : 2)) o.winner = winA ? g.a.code : g.b.code;
      }
      const locA = site === "N" ? 0 : (site === "H") === meIsA ? 1 : -1;
      if (locA !== base.loc) o.home = locA === 0 ? "neutral" : locA === 1 ? g.a.code : g.b.code;
      if (base.src === "add" || prev.add) o.add = true;
      if (prev.ok && !o.score && !o.winner) o.ok = true;
    }
    if (prev.note) o.note = prev.note;
    if (o.add && !o.score && !o.winner && !o.remove) return prev; // an added game must keep a result
    return o.remove || o.score || o.winner || o.home || o.ok ? o : null;
  }
  function drawTeamGames() {
    const el = $("#teamgames");
    const me = S.team;
    if (!me) { el.innerHTML = '<p class="center muted">Pick a team to see and fix its games.</p>'; return; }
    const D = S.data[S.gender];
    const games = D.games.filter((g) => g.a === me || g.b === me);
    const opps = D.teams.filter((t) => t !== me && (t.cls || t.gp)).sort((x, y) => x.name.localeCompare(y.name));
    el.innerHTML = `
      <h2>${esc(me.name)} <span class="small muted">${esc(me.cls ? CLASS_NAMES[me.cls] : me.st)} &middot; ${S.gender}</span></h2>
      <div class="tablewrap"><table class="data adm-games" style="margin:0">
        <thead><tr><th>Date</th><th>Opponent</th><th>Source says</th><th>Fix: score (${esc(me.name)} first) / result / site</th><th></th></tr></thead>
        <tbody>${games.map((g) => {
          const r = effGame(S.gender, g);
          const base = baseOf(g);
          const opp = g.a === me ? g.b : g.a;
          return `<tr data-key="${esc(g.key)}" class="${r.edited ? "chg" : ""}">
            <td>${dateLabel(g.date)}</td>
            <td>${g.a === me ? (r.loc < 0 ? "at " : r.loc === 0 ? "vs. " : "") : (r.loc > 0 ? "at " : r.loc === 0 ? "vs. " : "")}${esc(opp.name)}</td>
            <td class="small">${resultText(g, base, me)}${base.win || base.src === "add" ? ` <span class="muted">(${srcName[base.src] ?? base.src})</span>` : ""}</td>
            <td class="nowrap">${rowInputs(g, r, me)}</td>
            <td>${r.edited ? '<button class="undo" title="Back to the source data">Undo</button>' : ""}</td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>
      <p class="small muted">Change a score, pick W/L for a result with no score, change the site, or tick <i>remove</i> for a game that wasn't a real varsity game.
        Highlighted rows are corrected. Changes are kept until you press Save.</p>
      <h3>Add a game no source has</h3>
      <div class="box predictor" id="addgame">
        <input type="date" id="ag-date" max="${today}">
        <b>${esc(me.name)}</b>
        <select id="ag-site"><option value="H">home vs.</option><option value="N" selected>neutral vs.</option><option value="A">at</option></select>
        <input id="ag-opp" list="ag-opps" placeholder="Opponent" style="width:200px"><datalist id="ag-opps">${opps.map((t) => `<option value="${esc(t.name)}">`).join("")}</datalist>
        <input type="number" id="ag-s1" placeholder="${esc(me.name)}" style="width:80px"> -
        <input type="number" id="ag-s2" placeholder="Opp" style="width:70px">
        <button id="ag-add">Add</button> <span id="ag-msg" class="small"></span>
      </div>`;
    for (const tr of $$("tr[data-key]", el)) {
      const g = games.find((x) => x.key === tr.dataset.key);
      const update = () => {
        setGame(S.gender, g, readRow(tr, S.gender, g, me));
        tr.classList.toggle("chg", !!S.draft.games[S.gender][g.key]);
        refreshBar();
      };
      for (const inp of $$("input, select", tr)) inp.addEventListener("change", update);
      const undo = $(".undo", tr);
      if (undo) undo.onclick = () => { delete S.draft.games[S.gender][g.key]; drawTeamGames(); refreshBar(); };
    }
    $("#ag-add").onclick = () => {
      const date = $("#ag-date").value;
      const opp = opps.find((t) => t.name.toLowerCase() === $("#ag-opp").value.trim().toLowerCase());
      const s1 = Number.parseInt($("#ag-s1").value, 10), s2 = Number.parseInt($("#ag-s2").value, 10);
      const msg = (m) => { $("#ag-msg").innerHTML = m; };
      if (!date || date > today) return msg('<span class="l">Pick a date (today or earlier).</span>');
      if (!opp) return msg('<span class="l">Pick an opponent from the list.</span>');
      if (!(s1 >= 0 && s2 >= 0) || s1 === s2) return msg('<span class="l">Enter both scores (no ties).</span>');
      const key = gameKey(date, me.code, opp.code);
      if (D.games.some((g) => g.key === key)) return msg('<span class="l">That game is already listed above; fix it there.</span>');
      const site = $("#ag-site").value;
      S.draft.games[S.gender][key] = {
        add: true, score: { [me.code]: s1, [opp.code]: s2 },
        home: site === "N" ? "neutral" : site === "H" ? me.code : opp.code,
        teams: `${me.name} vs ${opp.name}`,
      };
      msg(`Added (saved with the next Save). It shows on the site after the rebuild.`);
      refreshBar();
    };
  }

  // ---------------------------------------------------------------- review
  function reviewTab() {
    const D = S.data[S.gender];
    const R = S.review[S.gender] || { conflicts: [], unmatched: [] };
    const name = (code) => D.byCode.get(code)?.name || code;
    const conflicts = [...R.conflicts].sort((x, y) => (y.winner - x.winner) || (x.date < y.date ? 1 : -1));
    const fmt = (c, s) => `${esc(name(c.a))} ${s[0]}, ${esc(name(c.b))} ${s[1]}`;
    const missing = D.games.filter((g) => !g.orig && g.src === "" && !g.win && g.date < today).sort((x, y) => (x.date < y.date ? 1 : -1));
    $("#tab").innerHTML = `
      <div class="center" style="margin:10px 0">${genderBar()}</div>
      <h2>Score disagreements <span class="small muted">DragonFly vs MaxPreps / SI.com</span></h2>
      <p class="small muted">Games where another site has a different final score than DragonFly. <b>Different winner</b> rows matter most.
        Pick which one is right; your choice is kept even if DragonFly changes later.</p>
      <div class="tablewrap"><table class="data wrap" style="margin:0">
        <thead><tr><th>Date</th><th>DragonFly</th><th>Other site</th><th></th><th>Decision</th></tr></thead>
        <tbody>${conflicts.map((c, i) => {
          const o = S.draft.games[S.gender][c.key];
          const fixed = o?.score && (o.score[c.a] > o.score[c.b] ? `${name(c.a)} won ${o.score[c.a]}-${o.score[c.b]}` : `${name(c.b)} won ${o.score[c.b]}-${o.score[c.a]}`);
          const decision = !o ? "" : o.ok ? "DragonFly is right" : fixed ? `fixed: ${fixed}` : o.remove ? "removed" : "edited";
          return `<tr class="${o ? "chg" : ""}">
            <td class="nowrap">${dateLabel(c.date)}</td>
            <td>${fmt(c, c.df)}</td>
            <td>${fmt(c, c.ext)} <span class="small muted">(${srcName[c.src] || c.src})</span></td>
            <td>${c.winner ? '<span class="tag up">different winner</span>' : '<span class="small muted">score only</span>'}</td>
            <td>${decision ? `<b class="small">${esc(decision)}</b> <button data-i="${i}" data-do="undo">Undo</button>` :
              `<button data-i="${i}" data-do="ext">Use ${srcName[c.src] || c.src}</button> <button data-i="${i}" data-do="ok">DragonFly is right</button>`}</td>
          </tr>`;
        }).join("") || '<tr><td colspan="5" class="center muted">None right now.</td></tr>'}</tbody>
      </table></div>

      <h2>Past games with no score <span class="small muted">${missing.length}</span></h2>
      <p class="small muted">No source has a result for these. Enter the score if you know it (first box is the first team), or tick <i>not played</i>.</p>
      <div class="tablewrap"><table class="data" style="margin:0">
        <thead><tr><th>Date</th><th>Game</th><th>Score</th><th></th></tr></thead>
        <tbody>${missing.map((g, i) => {
          const o = S.draft.games[S.gender][g.key];
          const sc = o?.score;
          return `<tr data-m="${i}" class="${o ? "chg" : ""}">
            <td>${dateLabel(g.date)}</td>
            <td>${esc(g.a.name)} ${g.loc > 0 ? "vs." : g.loc < 0 ? "at" : "vs."} ${esc(g.b.name)}${g.loc === 0 ? ' <span class="small muted">(neutral)</span>' : ""}</td>
            <td class="nowrap"><input type="number" class="s1" min="0" max="200" value="${sc ? sc[g.a.code] : ""}" title="${esc(g.a.name)}"> -
              <input type="number" class="s2" min="0" max="200" value="${sc ? sc[g.b.code] : ""}" title="${esc(g.b.name)}"></td>
            <td><label class="small"><input type="checkbox" class="rm" ${o?.remove ? "checked" : ""}> not played</label></td>
          </tr>`;
        }).join("") || '<tr><td colspan="4" class="center muted">Every past game has a result.</td></tr>'}</tbody>
      </table></div>`;
    bindGender(reviewTab);
    for (const b of $$("button[data-do]")) {
      b.onclick = () => {
        const c = conflicts[Number(b.dataset.i)];
        const games = S.draft.games[S.gender];
        const teams = `${name(c.a)} vs ${name(c.b)}`;
        if (b.dataset.do === "undo") delete games[c.key];
        else if (b.dataset.do === "ok") games[c.key] = { ok: true, teams };
        else games[c.key] = { score: { [c.a]: c.ext[0], [c.b]: c.ext[1] }, teams, note: `from ${srcName[c.src] || c.src}` };
        reviewTab(); refreshBar();
      };
    }
    for (const tr of $$("tr[data-m]")) {
      const g = missing[Number(tr.dataset.m)];
      const update = () => {
        const s1 = Number.parseInt($(".s1", tr).value, 10), s2 = Number.parseInt($(".s2", tr).value, 10);
        let o = null;
        if ($(".rm", tr).checked) o = { remove: true };
        else if (s1 >= 0 && s2 >= 0 && s1 !== s2 && s1 <= 200 && s2 <= 200) o = { score: { [g.a.code]: s1, [g.b.code]: s2 } };
        setGame(S.gender, g, o);
        tr.classList.toggle("chg", !!o);
        refreshBar();
      };
      for (const inp of $$("input", tr)) inp.addEventListener("change", update);
    }
  }

  // ---------------------------------------------------------------- all edits
  function editsTab() {
    const sch = Object.entries(S.draft.schools);
    const R = S.review;
    const games = ["boys", "girls"].flatMap((g) => Object.entries(S.draft.games[g]).map(([k, v]) => [g, k, v]));
    const descr = (g, k, v) => {
      const D = S.data[g];
      const [date, c1, c2] = k.split("|");
      const n = (c) => D.byCode.get(c)?.name || c;
      const what = v.remove ? "removed" : v.ok ? "DragonFly confirmed" : v.score ? `${n(c1)} ${v.score[c1]}, ${n(c2)} ${v.score[c2]}` : v.winner ? `${n(v.winner)} won (no score)` : "";
      const site = v.home === undefined ? "" : v.home === "neutral" ? "neutral site" : `${n(v.home)} home`;
      return `${dateLabel(date)}: ${esc(n(c1))} vs ${esc(n(c2))} &rarr; ${esc([v.add ? "added" : "", what, site].filter(Boolean).join(", "))}`;
    };
    const unmatched = ["boys", "girls"].flatMap((g) => (R[g]?.unmatched || []).map((k) => [g, k]));
    $("#tab").innerHTML = `
      <h2>Schools <span class="small muted">${sch.length}</span></h2>
      <table class="data" style="margin:0"><thead><tr><th>School</th><th>DragonFly</th><th>Corrected</th><th></th></tr></thead><tbody>
        ${sch.map(([code, o]) => {
          const s = S.schools.get(code);
          const was = s ? `${s.orig.cls ? `${CLASS_NAMES[s.orig.cls] || s.orig.cls}${s.orig.area ? `, Area ${s.orig.area}` : ""}` : "not ranked"}` : "";
          const now = [o.cls !== undefined ? (o.cls === "none" ? "not ranked" : `${CLASS_NAMES[o.cls]}${o.area ? `, Area ${o.area}` : ""}`) : "", o.name ? `named "${o.name}"` : ""].filter(Boolean).join("; ");
          return `<tr><td>${esc(s?.full || o.school || code)}</td><td>${esc(was)}</td><td>${esc(now)}</td><td><button data-s="${esc(code)}">Delete</button></td></tr>`;
        }).join("") || '<tr><td colspan="4" class="muted center">None</td></tr>'}
      </tbody></table>
      <h2>Games <span class="small muted">${games.length}</span></h2>
      <table class="data" style="margin:0"><thead><tr><th></th><th>Correction</th><th></th></tr></thead><tbody>
        ${games.map(([g, k, v]) => `<tr><td>${g}</td><td>${descr(g, k, v)}${v.note ? ` <span class="small muted">(${esc(v.note)})</span>` : ""}</td><td><button data-g2="${g}" data-k="${esc(k)}">Delete</button></td></tr>`).join("") || '<tr><td colspan="3" class="muted center">None</td></tr>'}
      </tbody></table>
      ${unmatched.length ? `<h2>Corrections that matched no game</h2><p class="small muted">The game may have been moved to another date or deleted in DragonFly. Delete these, or re-enter them on the right date.</p>
        <ul class="small">${unmatched.map(([g, k]) => `<li>${g}: ${descr(g, k, S.draft.games[g][k] || {})}</li>`).join("")}</ul>` : ""}
      <p class="small muted">Everything here is stored in <code>data/overrides.json</code> in the GitHub repo and applied on every ratings rebuild.</p>`;
    for (const b of $$("button[data-s]")) b.onclick = () => { delete S.draft.schools[b.dataset.s]; editsTab(); refreshBar(); };
    for (const b of $$("button[data-g2]")) b.onclick = () => { delete S.draft.games[b.dataset.g2][b.dataset.k]; editsTab(); refreshBar(); };
  }

  // ---------------------------------------------------------------- start
  window.addEventListener("beforeunload", (e) => { if (S.draft && diffCount()) { e.preventDefault(); e.returnValue = ""; } });
  $("#logout").onclick = (e) => { e.preventDefault(); sessionStorage.removeItem("anet-pw"); localStorage.removeItem("anet-pw"); PW = ""; loginView(); };
  if (PW) {
    api("login").then(init).catch(() => loginView());
  } else {
    loginView();
  }
})();
