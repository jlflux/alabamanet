// School-name helpers: short display names (KenPom style) and the alias keys
// used to match team names from other score sources (SI.com, MaxPreps).

// Hand-picked display names where the generic rules below are not enough.
const DISPLAY_OVERRIDES = {
  "Johnson Abernathy Graetz (JAG) High School": "JAG",
  "Alabama School of Cyber Technology & Engineering": "AL Cyber Tech",
  "Alabama School of Math and Science": "ASMS",
  "Alabama School for the Deaf": "AL School for the Deaf",
  "Cornerstone Schools Of Alabama": "Cornerstone",
  "Westminster School At Oak Mountain": "Westminster (Oak Mtn)",
  "Huffman High School-Magnet": "Huffman",
  "McIntosh High School (AL)": "McIntosh",
  "Carver Senior High School - Montgomery": "Carver (Montgomery)",
  "Central High School of Clay County": "Central (Clay County)",
  "Amelia Love  Johnson High School": "A.L. Johnson",
};

function titleCaseIfShouting(s) {
  if (s !== s.toUpperCase() || !/[A-Z]{3}/.test(s)) return s;
  return s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

export function displayName(full) {
  if (!full) return "Unknown";
  const raw = full.replace(/\s+/g, " ").trim();
  if (DISPLAY_OVERRIDES[full]) return DISPLAY_OVERRIDES[full];
  let s = titleCaseIfShouting(raw);
  let place = null;
  // "Central High School, Phenix City" -> name "Central", place "Phenix City"
  const comma = s.match(/^(.*?),\s*(.+)$/);
  if (comma) { s = comma[1]; place = comma[2]; }
  const dash = s.match(/^(.*?)\s+-\s+(.+)$/);
  if (!place && dash) { s = dash[1]; place = dash[2]; }
  s = s
    .replace(/\s+(Senior|Junior\/Senior|Jr\.?\/Sr\.?|Middle\/High|Middle-High)?\s*High School$/i, "")
    .replace(/\s+High$/i, "")
    .replace(/\s+School$/i, "")
    .trim();
  return place ? `${s} (${place})` : s;
}

// Lower-case, punctuation-free key: "St. Paul's Episcopal" -> "saint pauls episcopal"
export function normKey(s) {
  return (s || "")
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/['’`.]/g, "")
    .replace(/\bst\b/g, "saint")
    .replace(/\bmt\b/g, "mount")
    .replace(/\bft\b/g, "fort")
    .replace(/\bco\b/g, "county")
    .replace(/\bhs\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(high school|senior high school|high|school|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// All keys a team could plausibly be called by on another site.
export function aliasKeys(full, short, city) {
  const keys = new Set();
  const add = (x) => { const k = normKey(x); if (k) keys.add(k); };
  add(full);
  add(short);
  const base = short.replace(/\s*\(.*\)$/, "");
  const paren = (short.match(/\((.*)\)$/) || [])[1];
  if (paren) {
    add(`${base} ${paren}`);
    add(`${base} (${paren})`);
  } else {
    add(base);
  }
  if (city) add(`${base} ${city}`);
  // "Pike Liberal Arts" vs "Pike Liberal Arts School", "Saint Paul's" vs "St. Paul's Episcopal"
  add(base.replace(/\s+(Academy|Christian Academy|Christian School|Episcopal|Catholic|Preparatory|Prep)$/i, ""));
  add(base.replace(/\bCounty\b/i, "Co"));
  add(base.replace(/\bPreparatory\b/i, "Prep"));
  return [...keys];
}

export function slugify(s) {
  return normKey(s).replace(/\s+/g, "-") || "team";
}
