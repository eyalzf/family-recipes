import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import './style.css';
// @ts-ignore plain-JS shared module (also used by the Worker)
import { normalizeName, ogItemName } from '../shared/og-match.js';

type Member = { id: string; name: string; role: 'editor' | 'admin' };
type Ingredient = { name: string; quantity: number | null; unit: string; note: string;
  glutenFreeRequired?: boolean; purchaseQty?: number | null; purchaseUnit?: string };
type Recipe = any;

const token = () => localStorage.getItem('fr_device_token') || '';
async function api(path: string, opts: RequestInit = {}): Promise<any> {
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json',
    ...(token() ? { Authorization: `Bearer ${token()}` } : {}), ...(opts.headers || {}) } });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || j.error || `HTTP ${r.status}`), { data: j, status: r.status });
  return j;
}
function fmtQty(q: number | null): string {
  if (q == null) return '';
  const frac: [number, string][] = [[0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾']];
  const whole = Math.floor(q); const rem = q - whole;
  for (const [v, s] of frac) if (Math.abs(rem - v) < 0.04) return (whole ? `${whole} ` : '') + s;
  return String(Math.round(q * 100) / 100);
}
/* Purchase relevance: shopping popup shows only numeric purchase quantities.
   Cooking measures (spoon/cup) never appear there or in the OurGroceries
   note. purchaseQty=null => item listed with no portion at all. */
const COOKING_UNITS = new Set(['כף', 'כפות', 'כפית', 'כפיות', 'כוס', 'כוסות', 'קורט', 'חופן']);
const PURCHASE_UNITS = new Set(['יחידה', 'יחידות', 'חבילה', 'חבילות', 'קופסה', 'קופסאות', 'צרור',
  'גביע', 'שקית', 'בקבוק', 'צנצנת', 'ראש', 'ראשים', 'גבעולים', 'ענפים', 'ק"ג', 'קג', 'ליטר']);
function derivePurchase(ing: Ingredient): { qty: number | null; unit: string } {
  if (ing.purchaseQty !== undefined)
    return ing.purchaseQty != null && ing.purchaseQty > 0 && !COOKING_UNITS.has(ing.purchaseUnit || '')
      ? { qty: ing.purchaseQty, unit: ing.purchaseUnit || 'יחידות' } : { qty: null, unit: '' };
  const q = ing.quantity; const unit = (ing.unit || '').trim();
  if (q == null || !(q > 0) || COOKING_UNITS.has(unit)) return { qty: null, unit: '' };
  if (unit === 'גרם') return q >= 50 ? { qty: q, unit } : { qty: null, unit: '' };
  if (unit === 'מ"ל') return q >= 100 ? { qty: q, unit } : { qty: null, unit: '' };
  if (PURCHASE_UNITS.has(unit)) return { qty: Math.ceil(q), unit };
  return { qty: null, unit: '' };
}
/* Scale a purchase quantity with servings, rounding UP to buyable amounts:
   whole packs/units, 50g steps (100g above 500), half-kilo/litre steps. */
function scalePurchase(qty: number, unit: string, factor: number): number {
  const raw = qty * factor;
  if (unit === 'גרם' || unit === 'מ"ל') {
    const step = raw >= 500 ? 100 : 50;
    return Math.ceil(raw / step) * step;
  }
  if (unit === 'ק"ג' || unit === 'קג' || unit === 'ליטר') return Math.ceil(raw * 2) / 2;
  return Math.ceil(raw);
}
const CATEGORIES = ['מאפים', 'מרקים', 'קינוחים', 'עיקריות', 'סלטים', 'אחר'];
const CATEGORY_COLORS: Record<string, string> = {
  'מאפים': '#e07a3f', 'מרקים': '#c0392b', 'קינוחים': '#a04a7a',
  'עיקריות': '#9a3b26', 'סלטים': '#4e7a3a', 'אחר': '#7c6a4f',
};
const catColor = (c: string) => CATEGORY_COLORS[c] || '#7c6a4f';
const CATEGORY_ICONS: Record<string, string> = {
  'הכל': '🍽️', 'מאפים': '🥐', 'מרקים': '🍲', 'קינוחים': '🍰', 'עיקריות': '🍗',
  'סלטים': '🥗', 'ארוחת בוקר': '🍳', 'פסטה': '🍝', 'אחר': '🍴',
};
const catIcon = (c: string) => CATEGORY_ICONS[c] || '🍽️';

type DropdownOption = { value: string; label: string; icon?: string };
/* Custom dark-amber dropdown replacing native <select>: pill trigger with
   chevron, fixed-position popover (never clipped by table/modal overflow),
   selected check, full keyboard support, outside-click close, RTL. */
function Dropdown({ value, options, onChange, ariaLabel, className }: {
  value: string; options: DropdownOption[]; onChange: (v: string) => void;
  ariaLabel?: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; up: boolean } | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const selectedIdx = Math.max(0, options.findIndex((o) => o.value === value));
  const selected = options[selectedIdx];

  const place = () => {
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(Math.max(r.width, 190), window.innerWidth - 16);
    // RTL: align menu's inline-start (right) edge with the trigger's.
    const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
    const menuH = Math.min(options.length * 46 + 12, 320);
    const up = r.bottom + menuH + 8 > window.innerHeight && r.top > menuH;
    setPos({ top: up ? r.top - menuH - 6 : r.bottom + 6, left, width, up });
  };
  const openMenu = (idx = selectedIdx) => { setActive(idx); place(); setOpen(true); };
  const closeMenu = (refocus = false) => { setOpen(false); if (refocus) triggerRef.current?.focus(); };
  const choose = (i: number) => { onChange(options[i].value); closeMenu(true); };

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.focus();
  }, [open, active]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onScrollResize = () => place();
    document.addEventListener('pointerdown', onDoc);
    window.addEventListener('resize', onScrollResize);
    window.addEventListener('scroll', onScrollResize, true);
    return () => {
      document.removeEventListener('pointerdown', onDoc);
      window.removeEventListener('resize', onScrollResize);
      window.removeEventListener('scroll', onScrollResize, true);
    };
  }, [open, options.length]);

  const onTriggerKey = (e: React.KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      openMenu(e.key === 'ArrowUp' ? options.length - 1 : selectedIdx);
    }
  };
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((active + 1) % options.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((active - 1 + options.length) % options.length); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(options.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
    else if (e.key === 'Tab') closeMenu();
  };
  return (
    <span className={`dropdown ${className || ''}`} ref={rootRef}>
      <button type="button" ref={triggerRef} className="dropdown-trigger"
        aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
        onClick={() => (open ? closeMenu() : openMenu())} onKeyDown={onTriggerKey}>
        {selected?.icon && <span className="dropdown-icon" aria-hidden="true">{selected.icon}</span>}
        <span className="dropdown-label">{selected?.label}</span>
        <span className={`dropdown-chevron${open ? ' open' : ''}`} aria-hidden="true">▾</span>
      </button>
      {open && pos && createPortal(
        <div ref={menuRef} className="dropdown-menu" role="listbox" aria-label={ariaLabel}
          style={{ top: pos.top, left: pos.left, width: pos.width }}
          onKeyDown={onMenuKey}>
          {options.map((o, i) => (
            <button type="button" key={o.value} data-idx={i} role="option"
              aria-selected={i === selectedIdx} tabIndex={i === active ? 0 : -1}
              className={`dropdown-option${i === selectedIdx ? ' selected' : ''}${i === active ? ' active' : ''}`}
              onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
              {o.icon && <span className="dropdown-icon" aria-hidden="true">{o.icon}</span>}
              <span className="dropdown-label">{o.label}</span>
              <span className="dropdown-check" aria-hidden="true">{i === selectedIdx ? '✓' : ''}</span>
            </button>
          ))}
        </div>, document.body)}
    </span>
  );
}
/* Theme: כהה ענברי (dark amber), chosen by Eyal 2026-12-28. Permanent, no picker. */
async function compressToBase64(file: File): Promise<{ base64: string; contentType: string }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob: Blob = await new Promise((res) => canvas.toBlob((b) => res(b!), 'image/jpeg', 0.78));
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = ''; buf.forEach((b) => { bin += String.fromCharCode(b); });
  return { base64: btoa(bin), contentType: 'image/jpeg' };
}

function App() {
  const [member, setMember] = useState<Member | null>(null);
  const [dev, setDev] = useState(false);
  const [view, setView] = useState<'list' | 'recipe' | 'edit' | 'family' | 'profile'>('list');
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [membersPublic, setMembersPublic] = useState<any[]>([]);
  const [current, setCurrent] = useState<Recipe | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [notice, setNotice] = useState('');
  const [inviteState, setInviteState] = useState<any>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [updateReady, setUpdateReady] = useState<ServiceWorker | null>(null);
  const [filters, setFilters] = useState({ q: '', category: '', glutenFree: false, vegetarian: false, hasFreeze: false, maxTime: '', addedBy: '' });
  const [heroRecipes, setHeroRecipes] = useState<Recipe[]>([]);
  const [heroIdx, setHeroIdx] = useState(0);
  useEffect(() => { localStorage.removeItem('fr_theme'); }, []);

  const loadRecipes = async (f = filters) => {
    const p = new URLSearchParams();
    if (f.q) p.set('q', f.q); if (f.category) p.set('category', f.category);
    if (f.glutenFree) p.set('glutenFree', '1'); if (f.vegetarian) p.set('vegetarian', '1');
    if (f.hasFreeze) p.set('hasFreeze', '1'); if (f.maxTime) p.set('maxTime', f.maxTime);
    if (f.addedBy) p.set('addedBy', f.addedBy);
    const j = await api(`/api/recipes?${p}`); setRecipes(j.recipes);
  };
  useEffect(() => {
    api('/api/health').then((j) => setDev(j.dev)).catch(() => {});
    api('/api/me').then((j) => setMember(j.member)).catch(() => {});
    api('/api/members/public').then((j) => setMembersPublic(j.members)).catch(() => {});
    loadRecipes().catch(() => {});
    api('/api/recipes').then((j) => setHeroRecipes(j.recipes.filter((r: any) => r.images?.length).slice(0, 5))).catch(() => {});
    const inv = new URLSearchParams(location.search).get('invite');
    if (inv) {
      api('/api/invite/peek', { method: 'POST', body: JSON.stringify({ token: inv }) })
        .then((j) => setInviteState({ token: inv, presetName: j.presetName, name: j.presetName }))
        .catch(() => setInviteState({ used: true }));
    }
  }, []);
  /* App updates: register the SW, check for a new version on open, on
     refocus and every 5 minutes. When a new SW is installed and waiting,
     show "גרסה חדשה זמינה" — tapping רענון activates it and reloads.
     Nothing reloads mid-use without the tap. */
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let reg: ServiceWorkerRegistration | null = null;
    const check = () => { reg?.update().catch(() => {}); };
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((r) => {
      reg = r;
      if (r.waiting && navigator.serviceWorker.controller) setUpdateReady(r.waiting);
      r.addEventListener('updatefound', () => {
        const installing = r.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller)
            setUpdateReady(r.waiting || installing);
        });
      });
      check();
    }).catch(() => {});
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    const t = setInterval(check, 5 * 60 * 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
      clearInterval(t);
    };
  }, []);
  const applyUpdate = () => {
    if (!updateReady) { location.reload(); return; }
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!reloaded) { reloaded = true; location.reload(); }
    });
    updateReady.postMessage({ type: 'SKIP_WAITING' });
    // Fallback if controllerchange never fires (e.g. SW already active).
    setTimeout(() => { if (!reloaded) location.reload(); }, 3000);
  };
  useEffect(() => { const t = setTimeout(() => loadRecipes().catch(() => {}), 250); return () => clearTimeout(t); }, [filters]);
  useEffect(() => {
    if (heroRecipes.length < 2) return;
    const t = setInterval(() => setHeroIdx((i) => (i + 1) % heroRecipes.length), 4000);
    return () => clearInterval(t);
  }, [heroRecipes.length]);

  const openRecipe = async (id: string) => {
    const j = await api(`/api/recipes/${id}`); setCurrent(j.recipe); setHistory(j.history); setView('recipe');
    const path = `/recipe/${encodeURIComponent(id)}`;
    if (location.pathname !== path) window.history.pushState(null, '', path);
    window.scrollTo(0, 0);
  };
  const goList = () => {
    setView('list');
    if (location.pathname !== '/' || location.hash)
      window.history.pushState(null, '', '/' + location.search);
    window.scrollTo(0, 0);
  };
  /* Deep link: /recipe/<id> (shareable, OG-tagged by the Worker) opens
     that recipe; legacy #/recipe/<id> hash links keep working. */
  useEffect(() => {
    const fromUrl = () => {
      const m = location.pathname.match(/^\/recipe\/(.+)$/)
        || location.hash.match(/^#\/recipe\/(.+)$/);
      if (m) openRecipe(decodeURIComponent(m[1])).catch(() => goList());
      else setView((v) => (v === 'recipe' ? 'list' : v));
    };
    fromUrl();
    window.addEventListener('hashchange', fromUrl);
    window.addEventListener('popstate', fromUrl);
    return () => {
      window.removeEventListener('hashchange', fromUrl);
      window.removeEventListener('popstate', fromUrl);
    };
  }, []);

  return (
    <div className="app">
      <header>
        <button className="logo" onClick={goList}>🍲 ספר המתכונים המשפחתי</button>
        {dev && <span className="dev-badge">DEV</span>}
        <nav>
          <button onClick={goList}>מתכונים</button>
          {member && <button onClick={() => { setCurrent(null); setView('edit'); }}>+ מתכון</button>}
          {member?.role === 'admin' && <button onClick={() => setView('family')}>משפחה</button>}
          {member
            ? <button className="profile-nav" aria-label={`הפרופיל שלי (${member.name})`} title="הפרופיל שלי" onClick={() => setView('profile')}>👤 {member.name}</button>
            : <><span className="anon">צפייה אנונימית</span>
                <button className="primary enter-code" onClick={() => setPairingOpen(true)}>הזנת קוד</button></>}
        </nav>
      </header>
      {notice && <div className="notice" onClick={() => setNotice('')}>{notice}</div>}
      {updateReady && (
        <div className="update-banner" role="status">
          <span>גרסה חדשה זמינה</span>
          <button className="primary" onClick={applyUpdate}>רענון</button>
          <button onClick={() => setUpdateReady(null)}>לא עכשיו</button>
        </div>
      )}
      {inviteState && (
        <InviteModal state={inviteState} close={() => { setInviteState(null); window.history.replaceState(null, '', '/'); }}
          onDone={(m: Member) => { setMember(m); setInviteState(null); window.history.replaceState(null, '', '/'); setNotice(`ברוך הבא, ${m.name}`); }} />
      )}
      {pairingOpen && !member && (
        <PairingModal close={() => setPairingOpen(false)}
          onDone={(m: Member) => { setMember(m); setPairingOpen(false); setNotice(`מחובר כ${m.name}`); }} />
      )}
      {view === 'list' && (
        <main>
          {!!heroRecipes.length && (
            <section className="hero" aria-label="מתכונים מהספר">
              {heroRecipes.map((r, i) => (
                <img key={r.id} src={`/api/images/${r.images[0]}`} alt=""
                  className={i === heroIdx % heroRecipes.length ? 'hero-img active' : 'hero-img'} />
              ))}
              <div className="hero-overlay">
                <h1>מה מבשלים היום?</h1>
                <p>{heroRecipes[heroIdx % heroRecipes.length]?.title} · ספר המתכונים המשפחתי</p>
                <div className="hero-dots">
                  {heroRecipes.map((r, i) => (
                    <button key={r.id} aria-label={r.title}
                      className={i === heroIdx % heroRecipes.length ? 'dot active' : 'dot'}
                      onClick={() => setHeroIdx(i)} />
                  ))}
                </div>
              </div>
            </section>
          )}
          <div className="search-bar">
            <input placeholder="חיפוש מתכון או מרכיב…" value={filters.q}
              onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
          </div>
          <div className="chips" role="group" aria-label="קטגוריות">
            <button className={!filters.category ? 'chip active' : 'chip'}
              onClick={() => setFilters({ ...filters, category: '' })}>
              <span className="chip-icon" aria-hidden="true">{catIcon('הכל')}</span>הכל</button>
            {CATEGORIES.map((c) => (
              <button key={c} className={filters.category === c ? 'chip active' : 'chip'}
                style={{ ['--chip' as any]: catColor(c) }}
                onClick={() => setFilters({ ...filters, category: filters.category === c ? '' : c })}>
                <span className="chip-icon" aria-hidden="true">{catIcon(c)}</span>{c}</button>
            ))}
          </div>
          <div className="filters">
            <Dropdown className="filter-dropdown" ariaLabel="סינון לפי מי שהוסיף" value={filters.addedBy}
              onChange={(v) => setFilters({ ...filters, addedBy: v })}
              options={[{ value: '', label: 'הוסיף: כולם' },
                ...membersPublic.map((m) => ({ value: m.id, label: m.name }))]} />
            <Dropdown className="filter-dropdown" ariaLabel="סינון לפי זמן הכנה" value={filters.maxTime}
              onChange={(v) => setFilters({ ...filters, maxTime: v })}
              options={[{ value: '', label: 'זמן הכנה: הכל' }, { value: '15', label: 'עד 15 דק׳' },
                { value: '30', label: 'עד 30 דק׳' }, { value: '60', label: 'עד שעה' }]} />
            <label><input type="checkbox" checked={filters.glutenFree} onChange={(e) => setFilters({ ...filters, glutenFree: e.target.checked })} /> ללא גלוטן</label>
            <label><input type="checkbox" checked={filters.vegetarian} onChange={(e) => setFilters({ ...filters, vegetarian: e.target.checked })} /> צמחוני</label>
            <label><input type="checkbox" checked={filters.hasFreeze} onChange={(e) => setFilters({ ...filters, hasFreeze: e.target.checked })} /> מתאים להקפאה</label>
          </div>
          <div className="grid">
            {recipes.map((r) => (
              <article key={r.id} className="card" onClick={() => openRecipe(r.id)}>
                <div className="card-photo">
                  {r.images?.[0]
                    ? <img src={`/api/images/${r.images[0]}`} alt={r.title} loading="lazy" />
                    : <div className="card-photo-fallback">🍲</div>}
                  <span className="cat-chip" style={{ background: catColor(r.category) }}>{r.category}</span>
                  {r.freeze?.mode === 'planned' && <span className="freeze-badge">❄️ מתוכנן להקפאה</span>}
                  {r.freeze?.mode === 'available' && <span className="freeze-badge">❄️ אפשר להקפיא</span>}
                </div>
                <div className="card-body">
                  <h3>{r.title} {r.demo && <span className="demo">דמו</span>}</h3>
                  <p className="card-desc">{r.description}</p>
                  <div className="tags">
                    {r.prepMinutes && <span>⏱ {r.prepMinutes} דק׳</span>}
                    <span>{r.servings} {r.servingsUnit}</span>
                    {r.glutenFree && <span>ללא גלוטן</span>}
                  </div>
                  {(r.vegetarian || r.addedByName) && (
                    <p className="card-meta">
                      {[r.vegetarian ? 'צמחוני' : '', r.addedByName ? `הוסיף: ${r.addedByName}` : '']
                        .filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
              </article>
            ))}
            {!recipes.length && <p>לא נמצאו מתכונים.</p>}
          </div>
        </main>
      )}
      {view === 'recipe' && current && (
        <RecipeView recipe={current} history={history} member={member}
          onBack={goList}
          onEdit={() => setView('edit')} reload={() => openRecipe(current.id)} setNotice={setNotice}
          onDeleted={() => { goList(); loadRecipes(); }} />
      )}
      {view === 'edit' && member && (
        <RecipeForm initial={current} onCancel={() => setView(current ? 'recipe' : 'list')}
          onSaved={async (id: string) => { await loadRecipes(); openRecipe(id); }} />
      )}
      {view === 'family' && member?.role === 'admin' && <FamilyView member={member} setNotice={setNotice} />}
      {view === 'profile' && member && <ProfileView member={member} setMember={setMember} setNotice={setNotice} />}
      <footer>צפייה פתוחה לכולם · עריכה ושליחה לרשימת הקניות דורשות מכשיר רשום</footer>
    </div>
  );
}

function InviteModal({ state, close, onDone }: any) {
  const [name, setName] = useState(state.name || '');
  const [err, setErr] = useState('');
  if (state.used) return (
    <div className="modal-bg"><div className="modal">
      <h2>הקישור כבר נוצל</h2>
      <p>קישורי הזמנה הם חד-פעמיים. אפשר להמשיך לצפות במתכונים כאורח, לחבר את הדפדפן הזה
        עם קוד חיבור מהדפדפן הרשום (״הזנת קוד״ למעלה), או לבקש מהמנהל קישור חדש.</p>
      <button className="primary" onClick={close}>המשך לצפייה</button>
    </div></div>
  );
  const confirm = async () => {
    try {
      const j = await api('/api/invite/consume', { method: 'POST',
        body: JSON.stringify({ token: state.token, name, deviceLabel: navigator.userAgent.slice(0, 60) }) });
      localStorage.setItem('fr_device_token', j.deviceToken); onDone(j.member);
    } catch (e: any) { setErr(e.status === 410 ? 'הקישור כבר נוצל.' : e.message); }
  };
  return (
    <div className="modal-bg"><div className="modal">
      <h2>הצטרפות לספר המתכונים</h2>
      <p>המכשיר הזה יירשם על שמך. אפשר לאשר או לשנות את השם:</p>
      <input value={name} onChange={(e) => setName(e.target.value)} />
      {err && <p className="err">{err}</p>}
      <div className="row"><button className="primary" onClick={confirm}>אישור והצטרפות</button>
      <button onClick={close}>לא עכשיו</button></div>
    </div></div>
  );
}

/* Device pairing: registered browser shows a 6-digit code, the new
   browser enters it under "הזנת קוד" and enrolls as the same member. */
function PairingCodePanel({ setNotice }: any) {
  const [code, setCode] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setLeft(Math.max(0, Math.round((expiresAt - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [expiresAt]);
  const generate = async () => {
    setBusy(true);
    try {
      const j = await api('/api/pairing/code', { method: 'POST' });
      setCode(j.code); setExpiresAt(Date.parse(j.expiresAt));
    } catch (e: any) { setNotice(e.message); }
    setBusy(false);
  };
  const mm = String(Math.floor(left / 60)); const ss = String(left % 60).padStart(2, '0');
  return (
    <section className="panel">
      <h2>חיבור דפדפן נוסף</h2>
      <p className="muted">קוד חד-פעמי ל-5 דקות. בדפדפן החדש לוחצים ״הזנת קוד״ ומקלידים אותו.
        יצירת קוד חדש מבטלת את הקודם.</p>
      {code && left > 0 ? <>
        <div className="pairing-code" dir="ltr" aria-label={`קוד חיבור ${code}`}>{code}</div>
        <p className="muted">הקוד תקף עוד {mm}:{ss}</p>
      </> : code ? <p className="err">הקוד פג תוקף. אפשר ליצור קוד חדש.</p> : null}
      <button className="primary" disabled={busy} onClick={generate}>
        {code ? 'יצירת קוד חדש' : 'יצירת קוד חיבור'}</button>
    </section>
  );
}

function PairingModal({ close, onDone }: any) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true); setErr('');
    try {
      const j = await api('/api/pairing/redeem', { method: 'POST',
        body: JSON.stringify({ code, deviceLabel: navigator.userAgent.slice(0, 60) }) });
      localStorage.setItem('fr_device_token', j.deviceToken); onDone(j.member);
    } catch (e: any) {
      setErr(e.message || 'הקוד שגוי. בדקו את הספרות ונסו שוב.');
    }
    setBusy(false);
  };
  return (
    <div className="modal-bg"><div className="modal">
      <h2>הזנת קוד</h2>
      <p>הקלידו את קוד החיבור בן 6 הספרות שנוצר בדפדפן הרשום שלכם
        (בפרופיל או בעמוד המשפחה, ״חיבור דפדפן נוסף״).</p>
      <input className="pairing-input" dir="ltr" inputMode="numeric" autoComplete="one-time-code"
        placeholder="000000" maxLength={6} autoFocus value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        onKeyDown={(e) => { if (e.key === 'Enter' && code.length === 6) confirm(); }} />
      {err && <p className="err">{err}</p>}
      <div className="row">
        <button className="primary" disabled={busy || code.length !== 6} onClick={confirm}>חיבור</button>
        <button onClick={close}>ביטול</button>
      </div>
    </div></div>
  );
}

/* Link sharing (external users): native share sheet where available,
   clipboard fallback otherwise. Shared text: short description (it
   already starts with the recipe name, so no separate title line),
   servings/time/dietary meta, then the link on its own last line.
   The link is a /recipe/<id> path route (not a hash fragment) so the
   Worker can serve per-recipe Open Graph tags and the link preview
   image is the recipe photo. Built from origin only, so an invite
   query string in the current address can never leak into a share. */
function clampText(s: string, max = 140): string {
  const clean = (s || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + '…';
}
function recipeSharePayload(recipe: Recipe): { title: string; text: string; url: string } {
  const meta = [
    `${recipe.servings} ${recipe.servingsUnit}`,
    ...(recipe.prepMinutes ? [`${recipe.prepMinutes} דקות`] : []),
    ...(recipe.glutenFree ? ['ללא גלוטן'] : []),
    ...(recipe.vegetarian ? ['צמחוני'] : []),
  ].join(' · ');
  const url = `${location.origin}/recipe/${encodeURIComponent(recipe.id)}`;
  /* The URL goes in text on its own last line and the share payload omits
     the url field: with both, WhatsApp appended the link a second time,
     and with url alone it appended it inline after the meta line. */
  const lines = [clampText(recipe.description), meta, url].filter(Boolean);
  return {
    title: recipe.title,
    text: lines.join('\n'),
    url,
  };
}
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function RecipeView({ recipe, history, member, onBack, onEdit, reload, setNotice, onDeleted }: any) {
  const [servings, setServings] = useState(recipe.servings);
  const [adaptIdx, setAdaptIdx] = useState(-1);
  const [freezeMode, setFreezeMode] = useState(recipe.freeze?.mode === 'planned');
  const [freezeOpen, setFreezeOpen] = useState(recipe.freeze?.mode === 'planned');
  const [shopping, setShopping] = useState(false);
  const [shareMsg, setShareMsg] = useState<{ kind: 'err' | 'ok'; text: string } | null>(null);
  const [shopMsg, setShopMsg] = useState<{ kind: 'err' | 'ok'; text: string } | null>(null);
  const shopMsgRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (shopMsg) shopMsgRef.current?.scrollIntoView({ block: 'nearest' }); }, [shopMsg]);
  useEffect(() => { setServings(recipe.servings); setAdaptIdx(-1);
    setFreezeMode(recipe.freeze?.mode === 'planned');
    setFreezeOpen(recipe.freeze?.mode === 'planned'); setShopMsg(null); setShareMsg(null); }, [recipe.id]);
  const shareRecipe = async () => {
    const payload = recipeSharePayload(recipe);
    setShareMsg(null);
    const shareData = { title: payload.title, text: payload.text };
    if (typeof navigator.share === 'function' &&
        (typeof navigator.canShare !== 'function' || navigator.canShare(shareData))) {
      try {
        await navigator.share(shareData);
        return;
      } catch (e: any) {
        if (e?.name === 'AbortError') return; // user dismissed the share sheet
        // Any other share failure falls through to the clipboard.
      }
    }
    const copied = await copyText(payload.text);
    setShareMsg(copied
      ? { kind: 'ok', text: 'הקישור למתכון הועתק. אפשר להדביק אותו בכל צ׳אט או מייל.' }
      : { kind: 'err', text: `לא הצלחנו להעתיק. הקישור למתכון: ${payload.url}` });
  };
  const factor = servings / recipe.servings;
  const adaptation = adaptIdx >= 0 ? recipe.adaptations?.[adaptIdx] : null;
  const changeFor = (ing: Ingredient) => adaptation?.changes?.find((ch: any) =>
    ing.name.includes(ch.ingredient) || ch.ingredient.includes(ing.name));
  const uploadImage = async (file: File) => {
    try {
      const { base64, contentType } = await compressToBase64(file);
      await api(`/api/recipes/${recipe.id}/images`, { method: 'POST',
        body: JSON.stringify({ base64, contentType }) });
      setNotice('התמונה נוספה'); reload();
    } catch (e: any) { setNotice(e.message); }
  };
  const infoItems: [string, string][] = [
    ...(recipe.prepMinutes ? [['⏱', `${recipe.prepMinutes} דקות`] as [string, string]] : []),
    ['🍽', `${recipe.servings} ${recipe.servingsUnit}`],
    ...(recipe.glutenFree ? [['🌾', 'ללא גלוטן'] as [string, string]] : []),
    ...(recipe.vegetarian ? [['🥦', 'צמחוני'] as [string, string]] : []),
    ...(recipe.freeze?.mode === 'planned' ? [['❄️', 'מתוכנן להקפאה'] as [string, string]] : []),
    ...(recipe.freeze?.mode === 'available' ? [['❄️', 'אפשר להקפיא'] as [string, string]] : []),
    ...(recipe.addedByName ? [['👤', `הוסיף: ${recipe.addedByName}`] as [string, string]] : []),
    ['🗓', `עודכן ${new Date(recipe.updatedAt).toLocaleDateString('he-IL')}`],
  ];
  return (
    <main className="recipe">
      <div className="recipe-topbar">
        <button className="back-btn" onClick={onBack} aria-label="חזרה לרשימת המתכונים">
          <span className="back-arrow" aria-hidden="true">→</span> חזרה למתכונים
        </button>
        <button className="share-btn" onClick={shareRecipe}
          aria-label={`שיתוף המתכון ${recipe.title}`}>
          <svg className="share-icon" viewBox="0 0 24 24" width="18" height="18" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            aria-hidden="true">
            <path d="M12 3v12" /><path d="m7 8 5-5 5 5" />
            <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
          </svg>
          שיתוף
        </button>
      </div>
      {shareMsg && <p className={shareMsg.kind === 'err' ? 'share-feedback err-box' : 'share-feedback ok-box'}
        role={shareMsg.kind === 'err' ? 'alert' : 'status'}>{shareMsg.text}</p>}
      <section className="recipe-hero">
        {recipe.images?.[0]
          ? <img src={`/api/images/${recipe.images[0]}`} alt={recipe.title} />
          : <div className="card-photo-fallback big">🍲</div>}
        <div className="recipe-hero-overlay">
          <span className="cat-chip" style={{ background: catColor(recipe.category) }}>{recipe.category}</span>
          <h1>{recipe.title} {recipe.demo && <span className="demo">דמו</span>}</h1>
        </div>
      </section>
      <div className="info-card">
        {infoItems.map(([icon, text], i) => (
          <span className="info-item" key={i}><span className="info-icon" aria-hidden="true">{icon}</span>{text}</span>
        ))}
      </div>
      {recipe.imageAttribution?.photographer && (
        <p className="attribution">צילום: {recipe.imageAttribution.pageUrl
          ? <a href={recipe.imageAttribution.pageUrl} target="_blank" rel="noreferrer">{recipe.imageAttribution.photographer}</a>
          : recipe.imageAttribution.photographer}
          {recipe.imageAttribution.source ? ` · ${recipe.imageAttribution.source}` : ''}</p>
      )}
      <p className="recipe-desc">{recipe.description}</p>
      {recipe.images?.length > 1 && <div className="photos">{recipe.images.slice(1).map((k: string) =>
        <img key={k} src={`/api/images/${k}`} alt="" />)}</div>}

      <div className="variations-bar" role="group" aria-label="אפשרויות המתכון">
        <span className="var-group servings-ctl">
          <span className="var-label">מנות</span>
          <button aria-label="פחות מנות" onClick={() => setServings(Math.max(1, servings - 1))}>−</button>
          <strong>{servings} {recipe.servingsUnit}</strong>
          <button aria-label="עוד מנות" onClick={() => setServings(servings + 1)}>+</button>
          {servings !== recipe.servings &&
            <button className="var-reset" onClick={() => setServings(recipe.servings)}>איפוס</button>}
        </span>
        {!!recipe.adaptations?.length && (
          <span className="var-group segmented">
            <button className={adaptIdx === -1 ? 'active' : ''} onClick={() => setAdaptIdx(-1)}>מקורי</button>
            {recipe.adaptations.map((a: any, i: number) =>
              <button key={i} className={adaptIdx === i ? 'active' : ''} onClick={() => setAdaptIdx(i)}>{a.name}</button>)}
          </span>
        )}
      </div>
      {servings !== recipe.servings && recipe.scalingGuidance &&
        <p className="guidance">💡 {recipe.scalingGuidance}</p>}
      {adaptation && <p className="adapt-note">{adaptation.description}
        <span className="muted"> רק מוצרים שמסומנים במפורש ללא גלוטן נחשבים בטוחים.</span></p>}

      <div className="recipe-columns">
        <section className="col-ingredients">
          <h2>מרכיבים ל-{servings} {recipe.servingsUnit}</h2>
          <ul className="ingredients">
            {recipe.ingredients.map((ing: Ingredient, i: number) => {
              const ch = changeFor(ing);
              return <li key={i} className={ch ? 'changed' : ''}>
                {ing.quantity != null && <strong>{fmtQty(ing.quantity * factor)} {ing.unit} </strong>}
                {ch ? <><s>{ing.name}</s> ← <strong>{ch.replacement}</strong> <span className="muted">({ch.reason})</span></> : ing.name}
                {ing.note && <span className="muted"> · {ing.note}</span>}
              </li>;
            })}
          </ul>
          <button className="primary shopping-btn"
            onClick={() => member ? (setShopMsg(null), setShopping(true))
              : setShopMsg({ kind: 'err', text: 'שליחה לרשימת הקניות דורשת מכשיר רשום. פתחו את קישור ההזמנה האישי במכשיר הזה כדי להירשם.' })}>
            <span aria-hidden="true">🛒</span> להוסיף לעגלת הקניות
          </button>
          {shopMsg && <p ref={shopMsgRef} className={shopMsg.kind === 'err' ? 'shop-feedback err-box' : 'shop-feedback ok-box'}
            role={shopMsg.kind === 'err' ? 'alert' : 'status'}>{shopMsg.text}</p>}
        </section>
        <section className="col-steps">
          <h2>הכנה</h2>
          <ol>{recipe.steps.map((s: string, i: number) => <li key={i}>{s}</li>)}</ol>
        </section>
      </div>

      {recipe.freeze?.mode !== 'none' ? (
        <section className="panel freeze-panel">
          <button className="freeze-toggle" aria-expanded={freezeOpen}
            onClick={() => setFreezeOpen(!freezeOpen)}>
            <span>❄️ הקפאה · {recipe.freeze.mode === 'planned' ? 'מתוכנן להקפאה' : 'אפשר להקפיא'}</span>
            <span className="freeze-chevron" aria-hidden="true">{freezeOpen ? '▴' : '▾'}</span>
          </button>
          {freezeOpen && (
            <div className="freeze-body">
              <span className="var-group segmented" role="group" aria-label="מצב הקפאה או הגשה מיידית">
                <button className={freezeMode ? 'active' : ''} onClick={() => setFreezeMode(true)}>❄️ הקפאה</button>
                <button className={!freezeMode ? 'active' : ''} onClick={() => setFreezeMode(false)}>הגשה מיידית</button>
              </span>
              {freezeMode ? <>
                <p><strong>איך מקפיאים:</strong> {recipe.freeze.howToFreeze}</p>
                <p><strong>הגשה מהקפאה:</strong> {recipe.freeze.serveFromFrozen}</p>
                <p><strong>שמירה:</strong> {recipe.freeze.storageDuration}</p>
                {!!recipe.freeze.supplies?.length &&
                  <p className="muted">ציוד להקפאה יתווסף לעגלת הקניות: {recipe.freeze.supplies.join(', ')}</p>}
              </> : <p className="muted">הגשה מיידית, בלי הקפאה.</p>}
            </div>
          )}
        </section>
      ) : recipe.freeze?.noneReason &&
        <p className="muted freeze-none">לא מתאים להקפאה: {recipe.freeze.noneReason}</p>}

      {member && (
        <div className="row actions">
          <button onClick={onEdit}>עריכה</button>
          <label className="file-btn">הוספת תמונה
            <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && uploadImage(e.target.files[0])} /></label>
          {(member.role === 'admin' || recipe.addedBy === member.id) &&
            <button className="danger" onClick={async () => {
              if (confirm(`למחוק את "${recipe.title}"?`)) {
                await api(`/api/recipes/${recipe.id}`, { method: 'DELETE' }); onDeleted();
              }}}>מחיקה</button>}
        </div>
      )}
      {shopping && <ShoppingSheet recipe={recipe} servings={servings} factor={factor}
        adaptation={adaptation} freezeMode={freezeMode} close={() => setShopping(false)}
        onFeedback={(kind: 'err' | 'ok', text: string) => setShopMsg({ kind, text })} />}
      <section className="panel"><h2>היסטוריית שינויים</h2>
        {history.length ? <ul className="history">{history.map((h: any) =>
          <li key={h.id}>{new Date(h.createdAt).toLocaleString('he-IL')} · {h.memberName || '—'} · {h.summary}</li>)}</ul>
          : <p className="muted">אין שינויים מתועדים עדיין.</p>}
      </section>
    </main>
  );
}

function ShoppingSheet({ recipe, servings, factor, adaptation, freezeMode, close, onFeedback }: any) {
  /* The sheet mounts fresh on every open (parent renders it conditionally),
     so state always resets from the recipe: removals and edits from a
     previous open are never carried over. */
  const initial = useMemo(() => {
    const gfAdaptation = !!adaptation && /ללא גלוטן/.test(adaptation.name);
    const items = recipe.ingredients.map((ing: Ingredient, idx: number) => {
      const ch = adaptation?.changes?.find((x: any) => ing.name.includes(x.ingredient) || x.ingredient.includes(ing.name));
      // Clean purchase name; in the GF version the badge + ללג note carry the
      // gluten-free requirement, not a long replacement sentence.
      const name = gfAdaptation && ch ? ing.name : ch ? ch.replacement : ing.name;
      const purchase = derivePurchase(ing);
      const purchaseQty = purchase.qty != null ? scalePurchase(purchase.qty, purchase.unit, factor) : null;
      // GF marking only on gluten-relevant items, and only in a GF context:
      // the GF adaptation, or a recipe that is inherently gluten-free.
      const gf = (ing.glutenFreeRequired && (gfAdaptation || recipe.glutenFree)) || (gfAdaptation && !!ch);
      return { uid: `ing-${idx}`, name, purchaseQty, purchaseUnit: purchase.unit, gf };
    });
    if (freezeMode && recipe.freeze?.supplies?.length)
      recipe.freeze.supplies.forEach((s: string, idx: number) =>
        items.push({ uid: `freeze-${idx}`, name: s, purchaseQty: null, purchaseUnit: '', gf: false }));
    return items;
  }, []);
  const [items, setItems] = useState(initial);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  /* OurGroceries matching (Eyal 2026-12-29): each item previews its final
     OG name (quantity in parentheses) and category. Uncertain matches open
     a second dialog to lock the match before anything is sent. */
  const [matchInfo, setMatchInfo] = useState<Record<string, any>>({});
  const [categories, setCategories] = useState<string[]>([]);
  const [matchError, setMatchError] = useState('');
  const [matching, setMatching] = useState<any[] | null>(null); // uncertain rows
  const payloadItems = (list: any[]) => list.map((i: any) => ({
    name: i.name, purchaseQty: i.purchaseQty, purchaseUnit: i.purchaseUnit, gf: i.gf,
    ...(i.match ? { match: i.match } : {}) }));
  const refreshMatches = async (list: any[]) => {
    if (!list.length) return null;
    try {
      const j = await api(`/api/recipes/${recipe.id}/shopping/match`, { method: 'POST',
        body: JSON.stringify({ items: payloadItems(list) }) });
      setCategories(j.categories || []);
      setMatchError('');
      const byUid: Record<string, any> = {};
      list.forEach((it: any, i: number) => { byUid[it.uid] = j.results[i]; });
      setMatchInfo(byUid);
      return j;
    } catch (e: any) {
      setMatchError(e.message);
      onFeedback('err', e.message);
      return null;
    }
  };
  useEffect(() => { refreshMatches(initial); }, []);
  const patch = (i: number, fields: any) =>
    setItems(items.map((x: any, j: number) => j === i ? { ...x, ...fields } : x));
  const removeItem = (i: number) => setItems(items.filter((_: any, j: number) => j !== i));
  /* Slot reservation is decided from the full initial list, so removing
     items never resizes the remaining inputs. */
  const anyGf = initial.some((it: any) => it.gf);
  const anyQty = initial.some((it: any) => it.purchaseQty != null);
  const doSend = async (list: any[]) => {
    setBusy(true);
    try {
      const j = await api(`/api/recipes/${recipe.id}/shopping`, { method: 'POST',
        body: JSON.stringify({ items: payloadItems(list) }) });
      setResult(j); setMatching(null);
      onFeedback('ok', j.mocked ? j.message
        : `נשלחו ${j.added} פריטים לרשימת הקניות${j.skippedDuplicates ? `, ${j.skippedDuplicates} כפילויות דולגו` : ''}`);
    } catch (e: any) {
      if (e.data?.error === 'needs_matching') {
        setCategories(e.data.categories || categories);
        const uncertain = list.map((it: any, i: number) => ({ it, info: e.data.results[i] }))
          .filter(({ info }: any) => info && !info.certain);
        setMatching(uncertain);
      } else {
        setResult({ ok: false, message: e.message, payload: e.data?.payload });
        onFeedback('err', e.message);
      }
    }
    setBusy(false);
  };
  const send = async () => {
    // Re-match with current edits; uncertain items open the lock dialog.
    setBusy(true);
    const j = await refreshMatches(items);
    setBusy(false);
    if (!j) { setResult({ ok: false, message: matchError || 'לא הצלחנו להגיע ל-OurGroceries. שום דבר לא נשלח.' }); return; }
    const uncertain = items.map((it: any, i: number) => ({ it, info: j.results[i] }))
      .filter(({ info }: any) => info && !info.certain);
    if (uncertain.length) { setMatching(uncertain); return; }
    doSend(items);
  };
  const previewFor = (it: any) => {
    const info = matchInfo[it.uid];
    if (matchError) return 'השיוך ל-OurGroceries לא זמין כרגע';
    if (!info) return 'בודק שיוך ל-OurGroceries…';
    // Name/qty may have been edited since matching: recompute the final
    // name from the matched OG base name when still applicable.
    const base = info.certain && normalizeName(it.name) === normalizeName(info.name)
      ? info.ogName : it.name;
    const finalName = ogItemName(base, it.purchaseQty, it.purchaseUnit);
    if (!info.certain) return `${finalName} · דרוש שיוך`;
    return `${finalName}${info.category ? ` · ${info.category}` : ''}${info.alreadyActive ? ' · כבר ברשימה' : ''}`;
  };
  return (
    <div className="modal-bg"><div className="modal wide shop-modal" role="dialog" aria-modal="true">
      <div className="shop-head">
        <h2>לרשימת הקניות · {recipe.title} · {servings} {recipe.servingsUnit}{freezeMode ? ' · מצב הקפאה' : ''}</h2>
        <p className="muted">נשלח ל-OurGroceries, רשימת Shopping List. הכמות מופיעה בסוגריים בשם הפריט,
          כמו ב-OurGroceries, וההערה היא רק ללג לפריטים שחייבים להיות ללא גלוטן.
          כל פריט משויך לפריט או לקטגוריה קיימים; שיוך לא ודאי ייפתח לאישור לפני השליחה.</p>
      </div>
      <div className={`shop-scroll${anyGf ? ' has-gf' : ''}${anyQty ? ' has-qty' : ''}`}>
      {items.length === 0 &&
        <p className="muted shop-empty">כל הפריטים הוסרו. סגירה ופתיחה מחדש תחזיר את הרשימה המלאה.</p>}
      {items.map((it: any, i: number) => (
        <div className="shop-row" key={it.uid}>
          <button type="button" className="shop-remove" title="הסרה מהרשימה"
            aria-label={`הסרת ${it.name} מהרשימה`} onClick={() => removeItem(i)}>
            <span aria-hidden="true">✕</span>
          </button>
          <span className="shop-name">
            <input value={it.name} aria-label={`שם הפריט ${it.name}`}
              onChange={(e) => patch(i, { name: e.target.value, match: undefined })} />
            <span className="shop-preview" title={previewFor(it)}>{previewFor(it)}</span>
          </span>
          <span className="shop-badge-slot">
            {it.gf && <span className="gf-badge" role="img" aria-label="ללא גלוטן" title="חייב להיות מסומן במפורש ללא גלוטן">
              <span aria-hidden="true">🚫🌾</span>
              <span className="gf-full">ללא גלוטן</span><span className="gf-short">ללג</span></span>}
          </span>
          <span className="shop-qty">
            {it.purchaseQty != null && <>
              <input type="number" min="0" step="any" value={it.purchaseQty}
                aria-label={`כמות קנייה של ${it.name}`}
                onChange={(e) => patch(i, { purchaseQty: e.target.value === '' ? null : Number(e.target.value) })} />
              <span className="shop-unit">
                <span className="unit-full">{it.purchaseUnit}</span>
                <span className="unit-short">{({ 'יחידות': 'יח', 'יחידה': 'יח', 'חבילה': 'חב',
                  'חבילות': 'חב', 'קופסה': 'קופ', 'קופסאות': 'קופ', 'בקבוק': 'בק' } as any)[it.purchaseUnit] || it.purchaseUnit}</span>
              </span>
            </>}
          </span>
        </div>
      ))}
      </div>
      <div className="shop-footer">
        {(result || matchError) && <div className={result?.ok ? 'ok-box' : 'err-box'}>
          {result ? (result.ok ? (result.mocked ? result.message : `נשלחו ${result.added} פריטים${result.skippedDuplicates ? `, ${result.skippedDuplicates} כפילויות דולגו` : ''}`)
            : result.message) : matchError}
        </div>}
        <div className="shop-actions">
          <button className="primary" disabled={busy || items.length === 0} onClick={send}>{busy ? 'שולח…' : 'שליחה ל-OurGroceries'}</button>
          <button onClick={close}>סגירה</button>
        </div>
      </div>
      {matching && <MatchDialog uncertain={matching} categories={categories} busy={busy}
        close={() => setMatching(null)}
        onLock={(locks: Record<string, any>) => {
          const list = items.map((it: any) => locks[it.uid] ? { ...it, match: locks[it.uid] } : it);
          setItems(list);
          doSend(list);
        }} />}
    </div></div>
  );
}

/* Matching dialog: lock each uncertain ingredient to an existing
   OurGroceries item (searchable, existing items only) or confirm it as a
   new item in an existing category. Locks persist server-side. */
function MatchDialog({ uncertain, categories, busy, close, onLock }: any) {
  const [choices, setChoices] = useState<Record<string, any>>(() => {
    const init: Record<string, any> = {};
    for (const { it, info } of uncertain)
      if (info.suggestedCategory) init[it.uid] = { type: 'new', category: info.suggestedCategory };
    return init;
  });
  const [search, setSearch] = useState<Record<string, string>>({});
  const [found, setFound] = useState<Record<string, any[]>>({});
  const timers = useRef<Record<string, any>>({});
  const doSearch = (uid: string, q: string) => {
    setSearch((s: any) => ({ ...s, [uid]: q }));
    clearTimeout(timers.current[uid]);
    if (q.trim().length < 2) { setFound((f: any) => ({ ...f, [uid]: [] })); return; }
    timers.current[uid] = setTimeout(async () => {
      try {
        const j = await api('/api/og/items/search', { method: 'POST', body: JSON.stringify({ q }) });
        setFound((f) => ({ ...f, [uid]: j.items || [] }));
      } catch { setFound((f) => ({ ...f, [uid]: [] })); }
    }, 300);
  };
  const allChosen = uncertain.every(({ it }: any) => choices[it.uid]);
  const optionRow = (uid: string, value: any, label: string, sub: string) => {
    const selected = JSON.stringify(choices[uid]) === JSON.stringify(value);
    return (
      <button type="button" key={label + sub}
        className={`match-option${selected ? ' selected' : ''}`}
        aria-pressed={selected}
        onClick={() => setChoices({ ...choices, [uid]: value })}>
        <span className="match-check" aria-hidden="true">{selected ? '✓' : ''}</span>
        <span className="match-label">{label}</span>
        {sub && <span className="muted match-sub">{sub}</span>}
      </button>
    );
  };
  return (
    <div className="modal-bg match-bg"><div className="modal wide shop-modal" role="dialog" aria-modal="true"
      aria-label="שיוך פריטים ל-OurGroceries">
      <div className="shop-head">
        <h2>שיוך ל-OurGroceries</h2>
        <p className="muted">הפריטים הבאים לא שויכו בוודאות. בחרו פריט קיים ב-OurGroceries,
          או אשרו פריט חדש בקטגוריה קיימת. השיוך יישמר לפעמים הבאות.</p>
      </div>
      <div className="shop-scroll match-scroll">
        {uncertain.map(({ it, info }: any) => (
          <section className="match-item" key={it.uid}>
            <h3>{it.name}{it.gf ? ' 🚫🌾' : ''}</h3>
            {info.candidates?.length > 0 && <p className="muted match-hint">פריטים דומים קיימים:</p>}
            {info.candidates?.map((cand: any) =>
              optionRow(it.uid, { type: 'existing', ogName: cand.name }, cand.name, cand.category || ''))}
            <input className="match-search" placeholder="חיפוש פריט קיים ב-OurGroceries…"
              aria-label={`חיפוש פריט קיים עבור ${it.name}`}
              value={search[it.uid] || ''} onChange={(e) => doSearch(it.uid, e.target.value)} />
            {(found[it.uid] || [])
              .filter((f: any) => !info.candidates?.some((cand: any) => cand.name === f.name))
              .map((f: any) =>
                optionRow(it.uid, { type: 'existing', ogName: f.name }, f.name, f.category || ''))}
            <div className="match-new">
              {optionRow(it.uid, { type: 'new', category: choices[it.uid]?.type === 'new'
                  ? choices[it.uid].category : (info.suggestedCategory || categories[0] || '') },
                `פריט חדש: ${it.name}`, '')}
              <Dropdown ariaLabel={`קטגוריה עבור ${it.name}`}
                value={choices[it.uid]?.type === 'new' ? choices[it.uid].category
                  : (info.suggestedCategory || categories[0] || '')}
                onChange={(v) => setChoices({ ...choices, [it.uid]: { type: 'new', category: v } })}
                options={categories.map((cat: string) => ({ value: cat, label: cat }))} />
            </div>
          </section>
        ))}
      </div>
      <div className="shop-footer">
        <div className="shop-actions">
          <button className="primary" disabled={busy || !allChosen}
            onClick={() => onLock(choices)}>{busy ? 'שולח…' : 'שמירת השיוך ושליחה'}</button>
          <button onClick={close}>חזרה</button>
        </div>
      </div>
    </div></div>
  );
}

function RecipeForm({ initial, onCancel, onSaved }: any) {
  const [f, setF] = useState<any>(initial ? {
    ...initial,
    ingredientsText: initial.ingredients.map((i: Ingredient) =>
      [i.name, i.quantity ?? '', i.unit, i.note, i.glutenFreeRequired ? 'ללג' : '',
       i.purchaseQty === undefined ? '' : i.purchaseQty === null ? '-' : i.purchaseQty,
       i.purchaseUnit || ''].join(' | ')).join('\n'),
    stepsText: initial.steps.join('\n'),
    adaptationsText: (initial.adaptations || []).map((a: any) =>
      [a.name, a.description, ...(a.changes || []).map((ch: any) => `${ch.ingredient} => ${ch.replacement} :: ${ch.reason}`)].join('\n')).join('\n---\n'),
    freezeSupplies: (initial.freeze?.supplies || []).join(', '),
  } : { title: '', category: 'עיקריות', description: '', prepMinutes: 30, servings: 4, servingsUnit: 'מנות',
    glutenFree: false, vegetarian: false, ingredientsText: '', stepsText: '', scalingGuidance: '',
    adaptationsText: '', freeze: { mode: 'none', howToFreeze: '', serveFromFrozen: '', storageDuration: '', noneReason: '' },
    freezeSupplies: '', sourceUrl: '' });
  const [err, setErr] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState('');
  const hasVisual = !!(initial?.images?.length);
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const setFreeze = (k: string, v: any) => setF({ ...f, freeze: { ...f.freeze, [k]: v } });
  const save = async () => {
    const ingredients = f.ingredientsText.split('\n').filter(Boolean).map((line: string) => {
      const [name, quantity, unit, note, gf, purchaseQty, purchaseUnit] =
        line.split('|').map((s) => s.trim());
      return { name, quantity: quantity ? Number(quantity) : null, unit: unit || '', note: note || '',
        glutenFreeRequired: gf === 'ללג',
        // purchase: number+unit, '-' = no purchase portion, empty = derive
        ...(purchaseQty === '-' ? { purchaseQty: null, purchaseUnit: '' }
          : purchaseQty ? { purchaseQty: Number(purchaseQty), purchaseUnit: purchaseUnit || '' } : {}) };
    });
    const adaptations = f.adaptationsText.trim() ? f.adaptationsText.split('\n---\n').map((block: string) => {
      const lines = block.split('\n').filter(Boolean);
      return { name: lines[0] || '', description: lines[1] || '',
        changes: lines.slice(2).map((l) => { const [ingredient, rest] = l.split('=>').map((s) => s.trim());
          const [replacement, reason] = (rest || '').split('::').map((s) => s.trim());
          return { ingredient, replacement: replacement || '', reason: reason || '' }; }) };
    }) : [];
    if (!hasVisual && !photo) {
      setErr('כל מתכון חייב תמונה: צרפו תמונה של המנה.');
      return;
    }
    const body: any = { title: f.title, category: f.category, description: f.description,
      prepMinutes: Number(f.prepMinutes) || null, servings: Number(f.servings) || 4, servingsUnit: f.servingsUnit,
      glutenFree: f.glutenFree, vegetarian: f.vegetarian, ingredients,
      steps: f.stepsText.split('\n').filter(Boolean), scalingGuidance: f.scalingGuidance, adaptations,
      freeze: { ...f.freeze, supplies: f.freezeSupplies.split(',').map((s: string) => s.trim()).filter(Boolean) },
      sourceUrl: f.sourceUrl || '' };
    if (photo) {
      const { base64, contentType } = await compressToBase64(photo);
      body.imageBase64 = base64; body.imageContentType = contentType;
      // Editing: a newly chosen photo replaces the primary image (the old
      // one is deleted server-side), it is not appended.
      if (initial?.id) body.replaceImage = true;
    }
    try {
      if (initial?.id) { await api(`/api/recipes/${initial.id}`, { method: 'PUT', body: JSON.stringify(body) }); onSaved(initial.id); }
      else { const j = await api('/api/recipes', { method: 'POST', body: JSON.stringify(body) }); onSaved(j.id); }
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <main className="form">
      <h1>{initial ? 'עריכת מתכון' : 'מתכון חדש'}</h1>
      <label>שם<input value={f.title} onChange={(e) => set('title', e.target.value)} /></label>
      <div className="row">
        <div className="field"><span className="field-label">קטגוריה</span>
          <Dropdown ariaLabel="קטגוריה" value={f.category} onChange={(v) => set('category', v)}
            options={CATEGORIES.map((c) => ({ value: c, label: c, icon: catIcon(c) }))} /></div>
        <label>זמן הכנה (דק׳)<input type="number" value={f.prepMinutes} onChange={(e) => set('prepMinutes', e.target.value)} /></label>
        <label>מנות<input type="number" value={f.servings} onChange={(e) => set('servings', e.target.value)} /></label>
        <label>יחידה<input value={f.servingsUnit} onChange={(e) => set('servingsUnit', e.target.value)} /></label>
      </div>
      <label>תיאור<textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
      <div className="photo-field">
        <span className="photo-label">תמונת המנה {hasVisual ? '(בחירת תמונה חדשה תחליף את הנוכחית)' : '(חובה)'}</span>
        {(photoPreview || initial?.images?.[0]) &&
          <img className="photo-preview" src={photoPreview || `/api/images/${initial.images[0]}`} alt="" />}
        <label className="file-btn">בחירת תמונה
          <input type="file" accept="image/*" hidden onChange={(e) => {
            const file = e.target.files?.[0] || null;
            setPhoto(file); setPhotoPreview(file ? URL.createObjectURL(file) : '');
          }} /></label>
      </div>
      <div className="row">
        <label><input type="checkbox" checked={f.glutenFree} onChange={(e) => set('glutenFree', e.target.checked)} /> ללא גלוטן</label>
        <label><input type="checkbox" checked={f.vegetarian} onChange={(e) => set('vegetarian', e.target.checked)} /> צמחוני</label>
      </div>
      <label>מרכיבים (שורה לכל מרכיב: שם | כמות | יחידה | הערה | ללג | כמות קנייה | יחידת קנייה)
        <textarea rows={8} value={f.ingredientsText} onChange={(e) => set('ingredientsText', e.target.value)}
          placeholder={'פירורי לחם | 1.5 | כוסות | | ללג | 1 | חבילה\nביצים | 3 | יחידות | | | 3 | יחידות\nמלח | 1 | כפית | | | - |'} /></label>
      <p className="muted">כמות קנייה היא המספר שמופיע בעגלת הקניות (למשל 1 חבילה, 500 גרם).
        ״-״ פירושו בלי כמות קנייה, כמו מלח או תבלינים בכפית. ריק = חישוב אוטומטי מהכמות.
        ״ללג״ מסמן פריט שחייב להיות ללא גלוטן בגרסה ללא גלוטן.</p>
      <label>שלבי הכנה (שורה לכל שלב)<textarea rows={6} value={f.stepsText} onChange={(e) => set('stepsText', e.target.value)} /></label>
      <label>הנחיות כשמשנים כמות מנות<textarea value={f.scalingGuidance} onChange={(e) => set('scalingGuidance', e.target.value)} /></label>
      <label>התאמות (שם, תיאור, ואז שורות: מרכיב =&gt; תחליף :: סיבה; הפרדה בין התאמות ב----)
        <textarea rows={5} value={f.adaptationsText} onChange={(e) => set('adaptationsText', e.target.value)}
          placeholder={'ללא גלוטן\nגרסה בטוחה לצליאק\nקמח => קמח ללא גלוטן מסומן :: רק מוצר מסומן ללא גלוטן נחשב בטוח'} /></label>
      <div className="field"><span className="field-label">הקפאה</span>
        <Dropdown ariaLabel="הקפאה" value={f.freeze.mode} onChange={(v) => setFreeze('mode', v)}
          options={[{ value: 'planned', label: 'מתוכנן להקפאה', icon: '❄️' },
            { value: 'available', label: 'אפשר להקפיא', icon: '🧊' },
            { value: 'none', label: 'לא מתאים', icon: '🍽️' }]} /></div>
      {f.freeze.mode !== 'none' ? <>
        <label>איך מקפיאים<textarea value={f.freeze.howToFreeze} onChange={(e) => setFreeze('howToFreeze', e.target.value)} /></label>
        <label>הגשה מהקפאה<textarea value={f.freeze.serveFromFrozen} onChange={(e) => setFreeze('serveFromFrozen', e.target.value)} /></label>
        <label>משך שמירה<input value={f.freeze.storageDuration} onChange={(e) => setFreeze('storageDuration', e.target.value)} /></label>
        <label>ציוד להקפאה (מופרד בפסיקים)<input value={f.freezeSupplies} onChange={(e) => set('freezeSupplies', e.target.value)} /></label>
      </> : <label>למה לא מתאים להקפאה<input value={f.freeze.noneReason} onChange={(e) => setFreeze('noneReason', e.target.value)} /></label>}
      {err && <p className="err">{err}</p>}
      <div className="row"><button className="primary" onClick={save}>שמירה</button><button onClick={onCancel}>ביטול</button></div>
    </main>
  );
}

function FamilyView({ member, setNotice }: any) {
  const [members, setMembers] = useState<any[]>([]);
  const [activity, setActivity] = useState<any[]>([]);
  const [og, setOg] = useState<any>(null);
  const [storage, setStorage] = useState<any>(null);
  const [shownToken, setShownToken] = useState<any>(null); // {token, name}
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState(''); const [newRole, setNewRole] = useState('editor');
  const [newInvite, setNewInvite] = useState('');
  const [codeFor, setCodeFor] = useState<any>(null); // {name, link}
  const [removeFor, setRemoveFor] = useState<any>(null);
  const [ogDisconnectOpen, setOgDisconnectOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const load = async () => {
    setMembers((await api('/api/admin/members')).members);
    setActivity((await api('/api/admin/activity')).activity);
    setOg(await api('/api/admin/og/status'));
    setStorage(await api('/api/admin/storage'));
  };
  useEffect(() => { load().catch((e) => setNotice(e.message)); }, []);
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setNotice('הועתק'));
  const adminCount = members.filter((m) => m.role === 'admin').length;
  const lastLoginText = (m: any) => m.lastLogin
    ? new Date(m.lastLogin).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })
    : 'טרם התחבר';
  const generateCode = async (m: any) => {
    try {
      const j = await api(`/api/admin/members/${m.id}/invite`, { method: 'POST' });
      setCodeFor({ name: m.name, link: j.inviteLink }); load();
    } catch (e: any) { setNotice(e.message); }
  };
  return (
    <main>
      <div className="row spread">
        <h1>משפחה וניהול</h1>
        <button className="primary" onClick={() => { setAddOpen(true); setNewInvite(''); setNewName(''); setNewRole('editor'); }}>
          + הוספת חבר</button>
      </div>
      <p className="muted">העמוד הזה גלוי למנהלים בלבד. טוקן ל-Muse כל חבר יוצר בעצמו בפרופיל שלו,
        או המנהל יוצר עבורו מכפתור ״טוקן ל-Muse״ בשורת החבר.</p>
      <ClaudeTokenPanel setNotice={setNotice} />
      <PairingCodePanel setNotice={setNotice} />
      <section className="panel">
        <div className="table-wrap">
          <table className="members-table">
            <thead><tr>
              <th>שם</th><th>תפקיד</th><th>התחברות אחרונה</th><th>מכשירים</th><th>פעולות</th>
            </tr></thead>
            <tbody>
              {members.map((m) => (
                <React.Fragment key={m.id}>
                  <tr>
                    <td><strong>{m.name}</strong>{m.id === member.id && <span className="muted"> (אני)</span>}</td>
                    <td>
                      <Dropdown className="role-dropdown" ariaLabel={`תפקיד של ${m.name}`} value={m.role}
                        onChange={async (v) => {
                          try {
                            await api(`/api/admin/members/${m.id}`, { method: 'PUT', body: JSON.stringify({ role: v }) });
                          } catch (err: any) { setNotice(err.message); }
                          load();
                        }}
                        options={[{ value: 'editor', label: 'עורך' }, { value: 'admin', label: 'מנהל' }]} />
                    </td>
                    <td>{lastLoginText(m)}</td>
                    <td>{m.deviceCount}</td>
                    <td><div className="row table-actions">
                      <button onClick={() => generateCode(m)}>הפקת קוד</button>
                      <button aria-expanded={expanded === m.id}
                        onClick={() => setExpanded(m.id)}>טוקן ל-Muse</button>
                      <button className="danger" disabled={m.id === member.id}
                        title={m.id === member.id ? 'אי אפשר להסיר את עצמך' : `הסרת ${m.name}`}
                        onClick={() => setRemoveFor(m)}>הסרה</button>
                      <button aria-expanded={expanded === m.id}
                        onClick={() => setExpanded(expanded === m.id ? null : m.id)}>
                        {expanded === m.id ? 'סגירת פרטים' : 'פרטים'}</button>
                    </div></td>
                  </tr>
                  {expanded === m.id && (
                    <tr className="member-details"><td colSpan={5}>
                      <p className="muted">מכשירים רשומים: {m.deviceCount}</p>
                      {m.devices.map((d: any) => <div className="row" key={d.id}>
                        <span className="muted">{d.label || 'מכשיר'} · נרשם {new Date(d.created_at).toLocaleDateString('he-IL')}
                          {d.last_seen_at ? ` · נראה לאחרונה ${new Date(d.last_seen_at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</span>
                        <button onClick={async () => { await api(`/api/admin/devices/${d.id}`, { method: 'DELETE' }); load(); }}>ניתוק</button>
                      </div>)}
                      {m.inviteLink
                        ? <div className="row"><span>קישור הזמנה ממתין (חד-פעמי):</span>
                            <button onClick={() => copy(m.inviteLink)}>העתקה</button></div>
                        : <p className="muted">אין קישור הזמנה ממתין. ״הפקת קוד״ יוצר קישור חד-פעמי למכשיר נוסף.</p>}
                      <div className="claude-token-admin">
                        <div className="row">
                          <strong>טוקן ל-Muse</strong>
                          <span className="muted">פעילים: {m.apiTokens.length}. כל חבר יכול גם ליצור טוקן בעצמו בפרופיל שלו.</span>
                          <button className="primary" onClick={async () => {
                            const j = await api(`/api/admin/members/${m.id}/api-token`, { method: 'POST', body: JSON.stringify({ label: 'Muse' }) });
                            setShownToken({ token: j.token, name: m.name }); load();
                          }}>יצירת טוקן Muse עבור {m.name}</button>
                        </div>
                        {m.apiTokens.map((t: any) => <div className="row" key={t.id}>
                          <span className="muted">{t.label} · נוצר {new Date(t.created_at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}
                            {' · שימוש אחרון: '}{t.last_used_at
                              ? new Date(t.last_used_at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })
                              : 'עוד לא נעשה בו שימוש'}</span>
                          <button className="danger" onClick={async () => {
                            await api(`/api/admin/api-tokens/${t.id}`, { method: 'DELETE' }); load();
                          }}>ביטול טוקן</button>
                        </div>)}
                      </div>
                    </td></tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {addOpen && (
        <div className="modal-bg"><div className="modal">
          <h2>הוספת חבר</h2>
          {!newInvite ? <>
            <label>שם<input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus /></label>
            <div className="field"><span className="field-label">תפקיד</span>
              <Dropdown ariaLabel="תפקיד" value={newRole} onChange={setNewRole}
                options={[{ value: 'editor', label: 'עורך' }, { value: 'admin', label: 'מנהל' }]} /></div>
            <div className="row">
              <button className="primary" disabled={!newName.trim()} onClick={async () => {
                try {
                  const j = await api('/api/admin/members', { method: 'POST', body: JSON.stringify({ name: newName, role: newRole }) });
                  setNewInvite(j.inviteLink); load();
                } catch (e: any) { setNotice(e.message); }
              }}>הוספה והפקת קוד</button>
              <button onClick={() => setAddOpen(false)}>ביטול</button>
            </div>
          </> : <>
            <p>{newName} נוסף. זה קישור ההזמנה החד-פעמי שלו, לשליחה למכשיר שלו:</p>
            <code className="token">{newInvite}</code>
            <div className="row">
              <button className="primary" onClick={() => copy(newInvite)}>העתקת הקישור</button>
              <button onClick={() => setAddOpen(false)}>סגירה</button>
            </div>
          </>}
        </div></div>
      )}
      {codeFor && (
        <div className="modal-bg"><div className="modal">
          <h2>קוד הזמנה ל{codeFor.name}</h2>
          <p>קישור חד-פעמי לרישום מכשיר נוסף. קישור ממתין קודם בוטל.</p>
          <code className="token">{codeFor.link}</code>
          <div className="row">
            <button className="primary" onClick={() => copy(codeFor.link)}>העתקת הקישור</button>
            <button onClick={() => setCodeFor(null)}>סגירה</button>
          </div>
        </div></div>
      )}
      {removeFor && (
        <div className="modal-bg"><div className="modal">
          <h2>הסרת {removeFor.name}?</h2>
          <p>המכשירים, קישורי ההזמנה וטוקני ה-Muse של {removeFor.name} יבוטלו מיד.
            המתכונים שהוסיף יישארו בספר, עם שמו כמי שהוסיף אותם.</p>
          {removeFor.role === 'admin' && adminCount <= 1 &&
            <p className="err">זה המנהל האחרון, אי אפשר להסיר אותו.</p>}
          <div className="row">
            <button className="danger" disabled={removeFor.role === 'admin' && adminCount <= 1}
              onClick={async () => {
                try {
                  await api(`/api/admin/members/${removeFor.id}`, { method: 'DELETE' });
                  setNotice(`${removeFor.name} הוסר`); setRemoveFor(null); load();
                } catch (e: any) { setNotice(e.message); setRemoveFor(null); }
              }}>הסרה</button>
            <button onClick={() => setRemoveFor(null)}>ביטול</button>
          </div>
        </div></div>
      )}
      {shownToken && <section className="panel warn"><h2>טוקן Muse חדש עבור {shownToken.name}</h2>
        <p className="err">⚠️ הטוקן מוצג פעם אחת בלבד. העתיקו אותו עכשיו, אי אפשר לראות אותו שוב.</p>
        <code className="token">{shownToken.token}</code>
        <div className="row"><button className="primary" onClick={() => copy(shownToken.token)}>העתקת הטוקן</button>
        <button onClick={() => setShownToken(null)}>סגירה</button></div></section>}
      <section className={`panel${og?.connected ? ' og-connected' : ''}`}><h2>OurGroceries</h2>
        {og?.connected ? <>
          <p className="og-status"><span className="og-badge">✓ מחובר</span>
            <span>מרכיבים נשלחים לרשימת {og.listName || 'Shopping List'} ב-OurGroceries.</span></p>
          {og.connectedAt && <p className="muted">חובר בתאריך {new Date(og.connectedAt).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}</p>}
          {og.expiresAt && <p className="muted">תוקף החיבור נבדק אוטומטית. אם יפוג, יופיע כאן כפתור חיבור מחדש.</p>}
          <button className="danger-solid" onClick={() => setOgDisconnectOpen(true)}>ניתוק OurGroceries</button></>
        : og?.state === 'needs_reconnect' || og?.state === 'expired' ? <>
          <p className="og-status"><span className="og-badge off">החיבור פג</span>
            <span>חיבור OurGroceries פג וצריך לחבר מחדש כדי לשלוח מרכיבים לרשימת הקניות.</span></p>
          <div className="row">
            <button className="primary" onClick={async () => {
              try { const j = await api('/api/admin/og/start', { method: 'POST' }); location.href = j.url; }
              catch (e: any) { setNotice(e.message); }
            }}>חיבור מחדש ל-OurGroceries</button>
            <button className="danger-solid" onClick={() => setOgDisconnectOpen(true)}>ניתוק OurGroceries</button>
          </div></>
        : <><p><span className="og-badge off">לא מחובר</span></p>
          <p>החיבור נעשה פעם אחת על ידי המנהל{og?.mockInDev ? '. בפיתוח השליחה מסומלצת עד החיבור' : ''}.</p>
          <button className="primary" onClick={async () => {
            try { const j = await api('/api/admin/og/start', { method: 'POST' }); location.href = j.url; }
            catch (e: any) { setNotice(e.message); }
          }}>חיבור OurGroceries</button></>}
      </section>
      <section className="panel"><h2>אחסון וגיבוי</h2>
        {storage && <p>תמונות: {storage.imageCount} · {(storage.imageBytes / 1024 / 1024).toFixed(1)} MB מתוך תקרה של {(storage.capBytes / 1024 / 1024 / 1024).toFixed(0)} GB</p>}
        <button onClick={async () => {
          const r = await fetch('/api/admin/export', { headers: { Authorization: `Bearer ${token()}` } });
          const blob = await r.blob(); const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = 'family-recipes-export.json'; a.click();
        }}>ייצוא JSON</button>
      </section>
      <section className="panel"><h2>פעילות אחרונה</h2>
        <ul className="history">{activity.slice(0, 50).map((a) =>
          <li key={a.id}>{new Date(a.createdAt).toLocaleString('he-IL')} · {a.memberName || '—'} · {a.summary}</li>)}</ul>
      </section>
      {ogDisconnectOpen && (
        <div className="modal-bg"><div className="modal" role="alertdialog" aria-label="אישור ניתוק OurGroceries">
          <h2>לנתק את OurGroceries?</h2>
          <p>שליחת מרכיבים לרשימת Shopping List תפסיק{og?.mockInDev ? ' והשליחה בפיתוח תחזור להיות מסומלצת' : ''},
            עד חיבור מחדש על ידי המנהל.</p>
          <div className="row">
            <button className="danger-solid" onClick={async () => {
              try {
                await api('/api/admin/og/disconnect', { method: 'POST' });
                setNotice('OurGroceries נותק');
              } catch (e: any) { setNotice(e.message); }
              setOgDisconnectOpen(false); load();
            }}>ניתוק</button>
            <button onClick={() => setOgDisconnectOpen(false)}>ביטול</button>
          </div>
        </div></div>
      )}
    </main>
  );
}

/* Muse token self-service: every registered editor/admin generates and
   revokes their own token here. The token lets their Muse add recipes
   as them; it is shown once, stored hashed on the server. */
function ClaudeTokenPanel({ setNotice }: any) {
  const [tokens, setTokens] = useState<any[]>([]);
  const [shown, setShown] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const panelRef = useRef<HTMLElement>(null);
  const load = async () => {
    try { setTokens((await api('/api/me/api-tokens')).tokens); }
    catch (e: any) { setErr(e.message); }
  };
  useEffect(() => { load(); }, []);
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setNotice('הטוקן הועתק'));
  const generate = async () => {
    setBusy(true); setErr('');
    try {
      const j = await api('/api/me/api-tokens', { method: 'POST', body: JSON.stringify({ label: 'Muse' }) });
      setShown(j.token); load();
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const fmt = (iso: string | null) => iso
    ? new Date(iso).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }) : 'עוד לא נעשה בו שימוש';
  return (
    <section className="panel claude-token-panel" ref={panelRef} id="claude-token">
      <h2>טוקן ל-Muse</h2>
      <p className="muted">הטוקן מאפשר ל-Muse שלכם להוסיף ולערוך מתכונים בשמכם.
        יוצרים טוקן כאן, ומדביקים אותו פעם אחת בהגדרת החיבור של Muse.</p>
      {shown && <div className="token-shown">
        <p className="err">⚠️ הטוקן מוצג פעם אחת בלבד. העתיקו אותו עכשיו ושמרו במקום בטוח,
          אי אפשר לראות אותו שוב. מי שיש לו את הטוקן יכול לפעול בשמכם.</p>
        <code className="token">{shown}</code>
        <div className="row">
          <button className="primary" onClick={() => copy(shown)}>העתקת הטוקן</button>
          <button onClick={() => setShown('')}>סגירה</button>
        </div>
      </div>}
      {err && <p className="err">{err}</p>}
      {tokens.length > 0 && <ul className="token-list">
        {tokens.map((t) => <li key={t.id} className="row spread">
          <span>{t.label} · נוצר {fmt(t.createdAt)} · שימוש אחרון: {fmt(t.lastUsedAt)}</span>
          <button className="danger" onClick={async () => {
            try { await api(`/api/me/api-tokens/${t.id}`, { method: 'DELETE' }); setNotice('הטוקן בוטל'); load(); }
            catch (e: any) { setErr(e.message); }
          }}>ביטול טוקן</button>
        </li>)}
      </ul>}
      {!tokens.length && !shown && <p className="muted">אין עדיין טוקן פעיל.</p>}
      <button className="primary" disabled={busy} onClick={generate}>
        {tokens.length ? 'יצירת טוקן נוסף ל-Muse' : 'יצירת טוקן ל-Muse'}</button>
    </section>
  );
}

function ProfileView({ member, setMember, setNotice }: any) {
  const [name, setName] = useState(member.name);
  return (
    <main className="form"><h1>הפרופיל שלי</h1>
      <label>שם תצוגה<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      <div className="row">
        <button className="primary" onClick={async () => {
          const j = await api('/api/me', { method: 'PUT', body: JSON.stringify({ name }) });
          setMember(j.member); setNotice('השם עודכן');
        }}>שמירה</button>
        <button onClick={() => { localStorage.removeItem('fr_device_token'); location.reload(); }}>ניתוק המכשיר</button>
      </div>
      <p className="muted">הרשאה: {member.role === 'admin' ? 'מנהל' : 'עורך'}</p>
      <ClaudeTokenPanel setNotice={setNotice} />
      <PairingCodePanel setNotice={setNotice} />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
