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
process.exit(fail ? 1 : 0);
