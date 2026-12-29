import { readFileSync } from 'node:fs';
import { baseName, normalizeName, ogItemName, ogNote, resolveMatch, suggestCategory }
  from '../shared/og-match.js';
const seed = JSON.parse(readFileSync(new URL('../seed-demo.json', import.meta.url), 'utf8'));
let fail = 0;
const check = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fail++; };
check('8 demo recipes', seed.length === 8);
check('freeze modes: 3 planned, 1 available, 4 none',
  seed.filter(r => r.freeze.mode === 'planned').length === 3 &&
  seed.filter(r => r.freeze.mode === 'available').length === 1 &&
  seed.filter(r => r.freeze.mode === 'none').length === 4);
check('all have servings + unit + ingredients + steps',
  seed.every(r => r.servings > 0 && r.servingsUnit && r.ingredients.length && r.steps.length));
check('gluten-free adaptations mention labeled GF',
  seed.some(r => (r.adaptations || []).some(a => /ללא גלוטן/.test(a.name))));
const COOKING = new Set(['כף','כפות','כפית','כפיות','כוס','כוסות']);
check('every demo ingredient classified for purchase',
  seed.every(r => r.ingredients.every(i => 'purchaseQty' in i && 'glutenFreeRequired' in i)));
check('no cooking-measure purchase portions',
  seed.every(r => r.ingredients.every(i => i.purchaseQty == null || !COOKING.has(i.purchaseUnit))));
const schnitzel = seed.find(r => r.title === 'שניצל');
const byName = Object.fromEntries(schnitzel.ingredients.map(i => [i.name, i]));
check('schnitzel: salt/spices/oil have no purchase portion',
  ['מלח','פלפל שחור גרוס','פפריקה מתוקה','שמן לטיגון'].every(n => byName[n].purchaseQty === null));
check('schnitzel: breadcrumbs+flour numeric purchase + GF-required',
  byName['פירורי לחם'].purchaseQty === 1 && byName['פירורי לחם'].glutenFreeRequired &&
  byName['קמח לבן'].purchaseQty === 1 && byName['קמח לבן'].glutenFreeRequired);
check('schnitzel: chicken numeric purchase, salt not GF-marked',
  byName['חזה עוף פרוס לשניצלים'].purchaseQty === 1 && !byName['מלח'].glutenFreeRequired);
// OurGroceries matching + parenthesis naming (Eyal 2026-12-29)
check('og name: countable in parentheses', ogItemName('ביצים', 2, 'יחידות') === 'ביצים (2)');
check('og name: single countable no parenthesis', ogItemName('ביצים', 1, 'יחידות') === 'ביצים');
check('og name: weight keeps unit', ogItemName('חזה עוף', 1, 'ק"ג') === 'חזה עוף (1 ק"ג)');
check('og name: grams abbreviated like OG', ogItemName('עגבניות מרוסקות', 800, 'גרם') === 'עגבניות מרוסקות (800 גר)');
check('og name: pack keeps unit', ogItemName('פירורי לחם', 1, 'חבילה') === 'פירורי לחם (1 חבילה)');
check('og name: no portion no parenthesis', ogItemName('מלח', null, '') === 'מלח');
check('og name: existing parenthesis replaced', ogItemName('חמאה (2)', 3, 'יחידות') === 'חמאה (3)');
check('note only ללג', ogNote(true) === 'ללג' && ogNote(false) === '');
check('normalize: niqqud/quotes/spacing', normalizeName('  חָמָאָה  (2) ') === 'חמאה' &&
  normalizeName('ק״ג') === normalizeName('ק"ג'));
check('baseName strips quantity', baseName('תרסיס שמן (3)') === 'תרסיס שמן');
const catalog = [
  { name: 'חמאה', category: 'מוצרי חלב' },
  { name: 'חזה עוף', category: 'בשר' },
  { name: 'פירורי לחם זהב', category: 'אפייה' },
  { name: 'מלח', category: 'תבלינים' },
];
const cats = ['אפייה', 'בשר', 'מוצרי חלב', 'תבלינים', 'ירקות ופירות'];
check('exact match certain + category inherited',
  (() => { const r = resolveMatch('חמאה', false, catalog, cats, null);
    return r.certain && r.source === 'exact' && r.category === 'מוצרי חלב'; })());
check('partial match uncertain with candidates',
  (() => { const r = resolveMatch('חזה עוף פרוס לשניצלים', false, catalog, cats, null);
    return !r.certain && r.candidates.some(c => c.name === 'חזה עוף'); })());
check('locked match certain', (() => {
  const r = resolveMatch('חזה עוף פרוס לשניצלים', false, catalog, cats,
    { ogName: 'חזה עוף', category: 'בשר' });
  return r.certain && r.source === 'locked' && r.ogName === 'חזה עוף'; })());
check('locked new item keeps chosen category', (() => {
  const r = resolveMatch('קמח לבן', true, catalog, cats, { ogName: 'קמח לבן', category: 'אפייה' });
  return r.certain && r.category === 'אפייה'; })());
check('category suggestion only from existing categories',
  suggestCategory('עגבניות', cats) === 'ירקות ופירות' &&
  suggestCategory('עגבניות', ['בשר']) === null);
check('unknown ingredient uncertain, no invented category', (() => {
  const r = resolveMatch('משהו מוזר לגמרי', false, catalog, cats, null);
  return !r.certain && r.category === null; })());

process.exit(fail ? 1 : 0);
