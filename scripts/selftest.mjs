import { readFileSync } from 'node:fs';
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
process.exit(fail ? 1 : 0);
