// Manual corrections ("overrides") kept in data/overrides.json and applied on every build.
//
// {
//   "version": 1,
//   "schools": {                          keyed by DragonFly school code (both boys and girls)
//     "ABC123": { "cls": "5A", "area": "9", "name": "Parker", "school": "A.H. Parker High School", "note": "" }
//   },                                    cls: 6A 5A 4A 3A 2A 1A AA A Assoc, or "none" (not ranked)
//   "games": {
//     "girls": {                          keyed by "<date>|<code>|<code>" (codes sorted)
//       "2026-11-24|AAA111|BBB222": { "score": { "AAA111": 52, "BBB222": 48 } },
//       "...": { "winner": "AAA111" },    result without a score
//       "...": { "remove": true },        not a real varsity game
//       "...": { "home": "AAA111" },      fix the site ("neutral" for a neutral site)
//       "...": { "ok": true },            reviewed, the source is right
//       "...": { "add": true, "score": {...}, "home": "neutral" }   a game no source has
//     },
//     "boys": {}
//   }
// }
// "school", "teams" and "note" are free text for people reading the file.

export const CLASSES = ["6A", "5A", "4A", "3A", "2A", "1A", "AA", "A", "Assoc"];
export const GENDERS = ["boys", "girls"];
const CODE = /^[A-Z0-9]{3,12}$/;
const KEY = /^(\d{4}-\d{2}-\d{2})\|([A-Z0-9]{3,12})\|([A-Z0-9]{3,12})$/;

export function emptyOverrides() {
  return { version: 1, schools: {}, games: { boys: {}, girls: {} } };
}

export function gameKey(date, codeA, codeB) {
  return `${date}|${[codeA, codeB].sort().join("|")}`;
}

export function parseGameKey(key) {
  const m = KEY.exec(key);
  return m ? { date: m[1], codes: [m[2], m[3]] } : null;
}

const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const score = (v) => (Number.isInteger(v) && v >= 0 && v <= 200 ? v : undefined);

// Returns a cleaned copy; throws on anything malformed.
export function validateOverrides(input) {
  const bad = (msg) => { const e = new Error(`Invalid overrides: ${msg}`); e.status = 400; throw e; };
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("not an object");
  const out = emptyOverrides();
  for (const [code, s] of Object.entries(input.schools ?? {})) {
    if (!CODE.test(code)) bad(`school code ${code}`);
    if (!s || typeof s !== "object") bad(`school ${code}`);
    const o = {};
    if (s.cls !== undefined) {
      if (s.cls !== "none" && !CLASSES.includes(s.cls)) bad(`class ${s.cls} for ${code}`);
      o.cls = s.cls;
    }
    if (s.area !== undefined) {
      if (typeof s.area !== "string" || s.area.length > 12) bad(`area for ${code}`);
      o.area = s.area.trim();
    }
    if (s.name !== undefined) {
      const n = text(s.name, 60)?.trim();
      if (n) o.name = n;
    }
    for (const k of ["school", "note"]) if (text(s[k], 300)) o[k] = text(s[k], 300);
    if (o.cls !== undefined || o.area !== undefined || o.name !== undefined) out.schools[code] = o;
  }
  for (const g of GENDERS) {
    for (const [key, v] of Object.entries(input.games?.[g] ?? {})) {
      const k = parseGameKey(key);
      if (!k) bad(`game key ${key}`);
      if (!v || typeof v !== "object") bad(`game ${key}`);
      const o = {};
      if (v.remove === true) o.remove = true;
      if (v.ok === true) o.ok = true;
      if (v.add === true) o.add = true;
      if (v.score !== undefined) {
        const a = score(v.score?.[k.codes[0]]), b = score(v.score?.[k.codes[1]]);
        if (a === undefined || b === undefined || a === b) bad(`score for ${key}`);
        o.score = { [k.codes[0]]: a, [k.codes[1]]: b };
      }
      if (v.winner !== undefined) {
        if (!k.codes.includes(v.winner)) bad(`winner for ${key}`);
        if (!o.score) o.winner = v.winner;
      }
      if (v.home !== undefined) {
        if (v.home !== "neutral" && !k.codes.includes(v.home)) bad(`home for ${key}`);
        o.home = v.home;
      }
      if (o.add && !o.score && !o.winner) bad(`added game ${key} needs a result`);
      for (const f of ["teams", "note"]) if (text(v[f], 300)) o[f] = text(v[f], 300);
      if (o.remove || o.ok || o.score || o.winner || o.home) out.games[g][key] = o;
    }
  }
  if (JSON.stringify(out).length > 1_000_000) bad("too large");
  return out;
}
