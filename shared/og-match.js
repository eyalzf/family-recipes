// OurGroceries matching + naming rules (Eyal 2026-12-29), shared by the
// Worker (authoritative) and the frontend (preview).
//
// - An ingredient matches an existing OurGroceries item (Shopping List or
//   master/history) when the normalized names are exactly equal, or when a
//   locked mapping was saved from the matching dialog. Anything else is
//   uncertain and the user locks the match before sending.
// - New items get a category chosen ONLY from existing OG categories.
// - Quantity goes in the item name in OG parenthesis format, e.g.
//   "חמאה (2)", 'חזה עוף (1 ק"ג)'. The note is only "ללג" or empty.

const NIQQUD = /[֑-ׇ]/g;

/** Strip a trailing parenthesized quantity: "חמאה (2)" -> "חמאה". */
export function baseName(name) {
  return String(name || '').replace(/\s*\([^()]*\)\s*$/, '').trim();
}

/** Normalization for matching: niqqud, quotes, punctuation, spacing, case. */
export function normalizeName(name) {
  return baseName(name)
    .replace(NIQQUD, '')
    .replace(/[״"]/g, '"')
    .replace(/[׳']/g, "'")
    .replace(/[.,;:!?()[\]{}|/\\\-–—_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function matchKey(name, gf) {
  return `${normalizeName(name)}|${gf ? 'gf' : 'std'}`;
}

const COUNTABLE = new Set(['יחידה', 'יחידות']);
const UNIT_LABEL = { 'גרם': 'גר', 'מ"ל': 'מ"ל', 'ק"ג': 'ק"ג', 'קג': 'ק"ג' };

function fmtNumber(q) {
  const r = Math.round(q * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
}

/**
 * Final OurGroceries item name: base name plus quantity in parentheses.
 * Countable units show the number only ("ביצים (2)"); a single countable
 * unit needs no parenthesis. Weight/volume/pack units keep the unit
 * ('חזה עוף (1 ק"ג)', "פירורי לחם (1 חבילה)"). No purchase portion -> no
 * parenthesis at all.
 */
export function ogItemName(name, purchaseQty, purchaseUnit) {
  const base = baseName(name);
  const qty = purchaseQty != null && purchaseQty !== '' ? Number(purchaseQty) : null;
  if (qty == null || !(qty > 0)) return base;
  const unit = String(purchaseUnit || '').trim();
  if (!unit || COUNTABLE.has(unit)) {
    return qty === 1 ? base : `${base} (${fmtNumber(qty)})`;
  }
  return `${base} (${fmtNumber(qty)} ${UNIT_LABEL[unit] || unit})`;
}

/** Note is only for gluten-free. */
export function ogNote(gf) {
  return gf ? 'ללג' : '';
}

function tokens(name) {
  return new Set(normalizeName(name).split(' ').filter((t) => t.length > 1));
}

/** Similarity score 0..1 for candidate ranking (never enough for certain). */
export function similarity(a, b) {
  const na = normalizeName(a); const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = tokens(a); const tb = tokens(b);
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  const jaccard = common / Math.max(1, new Set([...ta, ...tb]).size);
  const substring = na.includes(nb) || nb.includes(na) ? 0.55 : 0;
  return Math.max(jaccard, substring);
}

/**
 * Category suggestion from ingredient keywords, restricted to categories
 * that already exist in OurGroceries. A suggestion is NOT a certain match;
 * the user confirms it in the matching dialog and it gets locked.
 */
const CATEGORY_HINTS = [
  [/עוף|בקר|בשר|הודו|כבש|נקניק|המבורגר|קבב/, ['בשר']],
  [/דג|סלמון|טונה|לברק|דניס/, ['דגים', 'שימורים']],
  [/גבינה|גבינת|מוצרלה|פרמז|קוטג|ריקוטה|פטה|בולגרית|צהובה/, ['גבינות', 'מוצרי חלב', 'מקרר']],
  [/חלב|שמנת|חמאה|יוגורט|לבן|אשל|גיל/, ['מוצרי חלב', 'מקרר']],
  [/ביצ/, ['מקרר', 'מוצרי חלב']],
  [/קמח|סוכר|אבקת|שמרים|וניל|קקאו|שוקולד|פירורי לחם/, ['אפייה', 'מאפיה', 'יבשים']],
  [/לחם|פיתה|לחמני|חלה|בגט|טורטייה|בורקס|בצק/, ['מאפיה', 'אפייה', 'קפואים']],
  [/פסטה|אורז|נודלס|אטריות|קוסקוס|בורגול|קינואה/, ['פסטה ואורז', 'יבשים', 'דגנים']],
  [/עדשים|חומוס|שעועית|אפונה יבשה|גריסים|שיבולת/, ['יבשים', 'דגנים']],
  [/שמן|חומץ/, ['שמנים', 'רטבים']],
  [/רוטב|קטשופ|מיונז|חרדל|סויה|טחינה|דבש|סילאן/, ['רטבים']],
  [/מלח|פלפל|פפריקה|כורכום|קינמון|תבלין|אורגנו|כמון|בהרט/, ['תבלינים']],
  [/שימורים|קופסת|מרוסקות|תירס|זיתים|מלפפון חמוץ/, ['שימורים']],
  [/קפוא|גלידה/, ['קפואים']],
  [/עגבני|מלפפון|בצל|שום|גזר|תפוח אדמה|חסה|פלפל|לימון|אבוקדו|פטריות|קישוא|חציל|כרוב|סלרי|פטרוזיליה|כוסברה|נענע|בזיליקום|ירק|פרי|תפוח|בננה|תות/, ['ירקות ופירות']],
];
export function suggestCategory(name, categories) {
  const existing = new Set(categories || []);
  for (const [re, prefs] of CATEGORY_HINTS) {
    if (re.test(name)) {
      const hit = prefs.find((c) => existing.has(c));
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Resolve one ingredient against the OG catalog.
 * catalog: [{name, category}] existing items (base names, any case).
 * locked: {ogName, category} | null from a previous user lock.
 * Returns {certain, source, ogName, category, candidates, suggestedCategory}
 */
export function resolveMatch(name, gf, catalog, categories, locked) {
  const byNorm = new Map();
  for (const item of catalog || []) {
    const key = normalizeName(item.name);
    if (key && !byNorm.has(key)) byNorm.set(key, item);
  }
  if (locked?.ogName) {
    const hit = byNorm.get(normalizeName(locked.ogName));
    // A locked existing item keeps its current OG category; a locked new
    // item keeps the category the user picked (validated by the caller).
    return { certain: true, source: 'locked', ogName: baseName(locked.ogName),
      category: hit?.category || locked.category || null, candidates: [],
      suggestedCategory: null };
  }
  const exact = byNorm.get(normalizeName(name));
  if (exact) {
    return { certain: true, source: 'exact', ogName: baseName(exact.name),
      category: exact.category || null, candidates: [], suggestedCategory: null };
  }
  const candidates = (catalog || [])
    .map((item) => ({ name: baseName(item.name), category: item.category || null,
      score: similarity(name, item.name) }))
    .filter((c) => c.score >= 0.3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ name: n, category }) => ({ name: n, category }));
  return { certain: false, source: 'none', ogName: baseName(name), category: null,
    candidates, suggestedCategory: suggestCategory(name, categories) };
}
