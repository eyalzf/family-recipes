import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

type Member = { id: string; name: string; role: 'editor' | 'admin' };
type Ingredient = { name: string; quantity: number | null; unit: string; note: string; glutenFreeRequired?: boolean };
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
const CATEGORIES = ['מאפים', 'מרקים', 'קינוחים', 'עיקריות', 'סלטים', 'אחר'];
const CATEGORY_COLORS: Record<string, string> = {
  'מאפים': '#e07a3f', 'מרקים': '#c0392b', 'קינוחים': '#a04a7a',
  'עיקריות': '#9a3b26', 'סלטים': '#4e7a3a', 'אחר': '#7c6a4f',
};
const catColor = (c: string) => CATEGORY_COLORS[c] || '#7c6a4f';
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
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);
  useEffect(() => { const t = setTimeout(() => loadRecipes().catch(() => {}), 250); return () => clearTimeout(t); }, [filters]);
  useEffect(() => {
    if (heroRecipes.length < 2) return;
    const t = setInterval(() => setHeroIdx((i) => (i + 1) % heroRecipes.length), 4000);
    return () => clearInterval(t);
  }, [heroRecipes.length]);

  const openRecipe = async (id: string) => {
    const j = await api(`/api/recipes/${id}`); setCurrent(j.recipe); setHistory(j.history); setView('recipe');
    if (location.hash !== `#/recipe/${id}`) window.history.pushState(null, '', `#/recipe/${id}`);
    window.scrollTo(0, 0);
  };
  const goList = () => {
    setView('list');
    if (location.hash) window.history.pushState(null, '', location.pathname + location.search);
    window.scrollTo(0, 0);
  };
  /* Deep link: #/recipe/<id> opens that recipe; back control returns to list. */
  useEffect(() => {
    const fromHash = () => {
      const m = location.hash.match(/^#\/recipe\/(.+)$/);
      if (m) openRecipe(decodeURIComponent(m[1])).catch(() => goList());
      else setView((v) => (v === 'recipe' ? 'list' : v));
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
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
            ? <button onClick={() => setView('profile')}>{member.name}</button>
            : <span className="anon">צפייה אנונימית</span>}
        </nav>
      </header>
      {notice && <div className="notice" onClick={() => setNotice('')}>{notice}</div>}
      {inviteState && (
        <InviteModal state={inviteState} close={() => { setInviteState(null); window.history.replaceState(null, '', '/'); }}
          onDone={(m: Member) => { setMember(m); setInviteState(null); window.history.replaceState(null, '', '/'); setNotice(`ברוך הבא, ${m.name}`); }} />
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
              onClick={() => setFilters({ ...filters, category: '' })}>הכל</button>
            {CATEGORIES.map((c) => (
              <button key={c} className={filters.category === c ? 'chip active' : 'chip'}
                style={{ ['--chip' as any]: catColor(c) }}
                onClick={() => setFilters({ ...filters, category: filters.category === c ? '' : c })}>{c}</button>
            ))}
          </div>
          <div className="filters">
            <select value={filters.addedBy} onChange={(e) => setFilters({ ...filters, addedBy: e.target.value })}>
              <option value="">הוסיף: כולם</option>{membersPublic.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <select value={filters.maxTime} onChange={(e) => setFilters({ ...filters, maxTime: e.target.value })}>
              <option value="">זמן הכנה: הכל</option><option value="15">עד 15 דק׳</option><option value="30">עד 30 דק׳</option><option value="60">עד שעה</option>
            </select>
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
                  <p>{r.description}</p>
                  <div className="tags">
                    {r.prepMinutes && <span>⏱ {r.prepMinutes} דק׳</span>}
                    <span>{r.servings} {r.servingsUnit}</span>
                    {r.glutenFree && <span>ללא גלוטן</span>}{r.vegetarian && <span>צמחוני</span>}
                    {r.addedByName && <span>הוסיף: {r.addedByName}</span>}
                  </div>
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
      {view === 'family' && member?.role === 'admin' && <FamilyView setNotice={setNotice} />}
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
      <p>קישורי הזמנה הם חד-פעמיים. אפשר להמשיך לצפות במתכונים כאורח, ולבקש מהמנהל קישור חדש למכשיר הזה.</p>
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

function RecipeView({ recipe, history, member, onBack, onEdit, reload, setNotice, onDeleted }: any) {
  const [servings, setServings] = useState(recipe.servings);
  const [adaptIdx, setAdaptIdx] = useState(-1);
  const [freezeMode, setFreezeMode] = useState(recipe.freeze?.mode === 'planned');
  const [freezeOpen, setFreezeOpen] = useState(recipe.freeze?.mode === 'planned');
  const [shopping, setShopping] = useState(false);
  const [shopMsg, setShopMsg] = useState<{ kind: 'err' | 'ok'; text: string } | null>(null);
  const shopMsgRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (shopMsg) shopMsgRef.current?.scrollIntoView({ block: 'nearest' }); }, [shopMsg]);
  useEffect(() => { setServings(recipe.servings); setAdaptIdx(-1);
    setFreezeMode(recipe.freeze?.mode === 'planned');
    setFreezeOpen(recipe.freeze?.mode === 'planned'); setShopMsg(null); }, [recipe.id]);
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
      <button className="back-btn" onClick={onBack} aria-label="חזרה לרשימת המתכונים">
        <span className="back-arrow" aria-hidden="true">→</span> חזרה למתכונים
      </button>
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
  const initial = useMemo(() => {
    const items = recipe.ingredients.map((ing: Ingredient) => {
      const ch = adaptation?.changes?.find((x: any) => ing.name.includes(x.ingredient) || x.ingredient.includes(ing.name));
      const name = ch ? ch.replacement : ing.name;
      const portion = ing.quantity != null ? `${fmtQty(ing.quantity * factor)} ${ing.unit}`.trim() : '';
      const gf = ing.glutenFreeRequired || (adaptation && /ללא גלוטן/.test(adaptation.name) && ch);
      return { name, note: [portion, gf ? 'ללג' : ''].filter(Boolean).join(' · '), include: true };
    });
    if (freezeMode && recipe.freeze?.supplies?.length)
      recipe.freeze.supplies.forEach((s: string) => items.push({ name: s, note: 'להקפאה', include: true }));
    return items;
  }, []);
  const [items, setItems] = useState(initial);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const j = await api(`/api/recipes/${recipe.id}/shopping`, { method: 'POST',
        body: JSON.stringify({ items: items.filter((i: any) => i.include) }) });
      setResult(j);
      onFeedback('ok', j.mocked ? j.message
        : `נשלחו ${j.added} פריטים לרשימת הקניות${j.skippedDuplicates ? `, ${j.skippedDuplicates} כפילויות דולגו` : ''}`);
    } catch (e: any) {
      setResult({ ok: false, message: e.message, payload: e.data?.payload });
      onFeedback('err', e.message);
    }
    setBusy(false);
  };
  const copyList = () => {
    const text = items.filter((i: any) => i.include).map((i: any) => i.note ? `${i.name} (${i.note})` : i.name).join('\n');
    navigator.clipboard.writeText(text).then(() => { setResult({ ok: true, mocked: true, message: 'הרשימה הועתקה' }); onFeedback('ok', 'הרשימה הועתקה'); });
  };
  return (
    <div className="modal-bg"><div className="modal wide">
      <h2>לרשימת הקניות · {recipe.title} · {servings} {recipe.servingsUnit}{freezeMode ? ' · מצב הקפאה' : ''}</h2>
      <p className="muted">נשלח ל-OurGroceries, רשימת Shopping List. הכמות והערת ללג נכנסות להערת הפריט.</p>
      {items.map((it: any, i: number) => (
        <div className="shop-row" key={i}>
          <input type="checkbox" checked={it.include} onChange={(e) =>
            setItems(items.map((x: any, j: number) => j === i ? { ...x, include: e.target.checked } : x))} />
          <input value={it.name} onChange={(e) =>
            setItems(items.map((x: any, j: number) => j === i ? { ...x, name: e.target.value } : x))} />
          <input value={it.note} placeholder="הערה" onChange={(e) =>
            setItems(items.map((x: any, j: number) => j === i ? { ...x, note: e.target.value } : x))} />
        </div>
      ))}
      {result && <div className={result.ok ? 'ok-box' : 'err-box'}>
        {result.ok ? (result.mocked ? result.message : `נשלחו ${result.added} פריטים${result.skippedDuplicates ? `, ${result.skippedDuplicates} כפילויות דולגו` : ''}`)
          : result.message}
      </div>}
      <div className="row">
        <button className="primary" disabled={busy} onClick={send}>{busy ? 'שולח…' : 'שליחה ל-OurGroceries'}</button>
        <button onClick={copyList}>העתקת רשימה</button>
        <button onClick={close}>סגירה</button>
      </div>
    </div></div>
  );
}

function RecipeForm({ initial, onCancel, onSaved }: any) {
  const [f, setF] = useState<any>(initial ? {
    ...initial,
    ingredientsText: initial.ingredients.map((i: Ingredient) =>
      [i.name, i.quantity ?? '', i.unit, i.note, i.glutenFreeRequired ? 'ללג' : ''].join(' | ')).join('\n'),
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
  const [generatedVisual, setGeneratedVisual] = useState(false);
  const hasVisual = !!(initial?.images?.length);
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const setFreeze = (k: string, v: any) => setF({ ...f, freeze: { ...f.freeze, [k]: v } });
  const save = async () => {
    const ingredients = f.ingredientsText.split('\n').filter(Boolean).map((line: string) => {
      const [name, quantity, unit, note, gf] = line.split('|').map((s) => s.trim());
      return { name, quantity: quantity ? Number(quantity) : null, unit: unit || '', note: note || '',
        glutenFreeRequired: gf === 'ללג' };
    });
    const adaptations = f.adaptationsText.trim() ? f.adaptationsText.split('\n---\n').map((block: string) => {
      const lines = block.split('\n').filter(Boolean);
      return { name: lines[0] || '', description: lines[1] || '',
        changes: lines.slice(2).map((l) => { const [ingredient, rest] = l.split('=>').map((s) => s.trim());
          const [replacement, reason] = (rest || '').split('::').map((s) => s.trim());
          return { ingredient, replacement: replacement || '', reason: reason || '' }; }) };
    }) : [];
    if (!hasVisual && !photo && !generatedVisual) {
      setErr('כל מתכון חייב תמונה: צרפו תמונה של המנה, או סמנו שימוש בתמונה מג׳ונרטת.');
      return;
    }
    const body: any = { title: f.title, category: f.category, description: f.description,
      prepMinutes: Number(f.prepMinutes) || null, servings: Number(f.servings) || 4, servingsUnit: f.servingsUnit,
      glutenFree: f.glutenFree, vegetarian: f.vegetarian, ingredients,
      steps: f.stepsText.split('\n').filter(Boolean), scalingGuidance: f.scalingGuidance, adaptations,
      freeze: { ...f.freeze, supplies: f.freezeSupplies.split(',').map((s: string) => s.trim()).filter(Boolean) },
      sourceUrl: f.sourceUrl || '', generatedVisual };
    if (photo) {
      const { base64, contentType } = await compressToBase64(photo);
      body.imageBase64 = base64; body.imageContentType = contentType;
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
        <label>קטגוריה<select value={f.category} onChange={(e) => set('category', e.target.value)}>
          {CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>זמן הכנה (דק׳)<input type="number" value={f.prepMinutes} onChange={(e) => set('prepMinutes', e.target.value)} /></label>
        <label>מנות<input type="number" value={f.servings} onChange={(e) => set('servings', e.target.value)} /></label>
        <label>יחידה<input value={f.servingsUnit} onChange={(e) => set('servingsUnit', e.target.value)} /></label>
      </div>
      <label>תיאור<textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
      <div className="photo-field">
        <span className="photo-label">תמונת המנה {hasVisual ? '(יש תמונה, אפשר להוסיף עוד)' : '(חובה)'}</span>
        {(photoPreview || initial?.images?.[0]) &&
          <img className="photo-preview" src={photoPreview || `/api/images/${initial.images[0]}`} alt="" />}
        <label className="file-btn">בחירת תמונה
          <input type="file" accept="image/*" hidden onChange={(e) => {
            const file = e.target.files?.[0] || null;
            setPhoto(file); setPhotoPreview(file ? URL.createObjectURL(file) : '');
            if (file) setGeneratedVisual(false);
          }} /></label>
        {!hasVisual && !photo && (
          <label className="generated-check">
            <input type="checkbox" checked={generatedVisual}
              onChange={(e) => setGeneratedVisual(e.target.checked)} />
            אין לי תמונה, להשתמש בתמונה מג׳ונרטת עם שם המנה
          </label>
        )}
      </div>
      <div className="row">
        <label><input type="checkbox" checked={f.glutenFree} onChange={(e) => set('glutenFree', e.target.checked)} /> ללא גלוטן</label>
        <label><input type="checkbox" checked={f.vegetarian} onChange={(e) => set('vegetarian', e.target.checked)} /> צמחוני</label>
      </div>
      <label>מרכיבים (שורה לכל מרכיב: שם | כמות | יחידה | הערה | ללג)
        <textarea rows={8} value={f.ingredientsText} onChange={(e) => set('ingredientsText', e.target.value)}
          placeholder={'קמח | 2 | כוסות |\nביצים | 3 | יחידות |'} /></label>
      <label>שלבי הכנה (שורה לכל שלב)<textarea rows={6} value={f.stepsText} onChange={(e) => set('stepsText', e.target.value)} /></label>
      <label>הנחיות כשמשנים כמות מנות<textarea value={f.scalingGuidance} onChange={(e) => set('scalingGuidance', e.target.value)} /></label>
      <label>התאמות (שם, תיאור, ואז שורות: מרכיב =&gt; תחליף :: סיבה; הפרדה בין התאמות ב----)
        <textarea rows={5} value={f.adaptationsText} onChange={(e) => set('adaptationsText', e.target.value)}
          placeholder={'ללא גלוטן\nגרסה בטוחה לצליאק\nקמח => קמח ללא גלוטן מסומן :: רק מוצר מסומן ללא גלוטן נחשב בטוח'} /></label>
      <label>הקפאה<select value={f.freeze.mode} onChange={(e) => setFreeze('mode', e.target.value)}>
        <option value="planned">מתוכנן להקפאה</option><option value="available">אפשר להקפיא</option><option value="none">לא מתאים</option>
      </select></label>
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

function FamilyView({ setNotice }: any) {
  const [members, setMembers] = useState<any[]>([]);
  const [activity, setActivity] = useState<any[]>([]);
  const [og, setOg] = useState<any>(null);
  const [storage, setStorage] = useState<any>(null);
  const [newName, setNewName] = useState(''); const [newRole, setNewRole] = useState('editor');
  const [shownToken, setShownToken] = useState('');
  const load = async () => {
    setMembers((await api('/api/admin/members')).members);
    setActivity((await api('/api/admin/activity')).activity);
    setOg(await api('/api/admin/og/status'));
    setStorage(await api('/api/admin/storage'));
  };
  useEffect(() => { load().catch((e) => setNotice(e.message)); }, []);
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setNotice('הועתק'));
  return (
    <main>
      <h1>משפחה וניהול</h1>
      <section className="panel"><h2>חבר חדש</h2>
        <div className="row">
          <input placeholder="שם" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <select value={newRole} onChange={(e) => setNewRole(e.target.value)}>
            <option value="editor">עורך</option><option value="admin">מנהל</option></select>
          <button className="primary" onClick={async () => {
            const j = await api('/api/admin/members', { method: 'POST', body: JSON.stringify({ name: newName, role: newRole }) });
            setNewName(''); await load(); copy(j.inviteLink); setNotice('החבר נוסף וקישור ההזמנה החד-פעמי הועתק');
          }}>הוספה + קישור הזמנה</button>
        </div>
      </section>
      {members.map((m) => (
        <section className="panel" key={m.id}>
          <div className="row spread"><strong>{m.name}</strong>
            <select value={m.role} onChange={async (e) => {
              await api(`/api/admin/members/${m.id}`, { method: 'PUT', body: JSON.stringify({ role: e.target.value }) }); load();
            }}><option value="editor">עורך</option><option value="admin">מנהל</option></select></div>
          <p className="muted">מכשירים רשומים: {m.devices.length}</p>
          {m.devices.map((d: any) => <div className="row" key={d.id}>
            <span className="muted">{d.label || 'מכשיר'} · {new Date(d.created_at).toLocaleDateString('he-IL')}</span>
            <button onClick={async () => { await api(`/api/admin/devices/${d.id}`, { method: 'DELETE' }); load(); }}>ניתוק</button>
          </div>)}
          {m.inviteLink
            ? <div className="row"><span>קישור הזמנה ממתין (חד-פעמי):</span>
                <button onClick={() => copy(m.inviteLink)}>העתקה</button>
                <button onClick={async () => { const j = await api(`/api/admin/members/${m.id}/invite`, { method: 'POST' }); copy(j.inviteLink); load(); }}>יצירת קישור חדש</button></div>
            : <button onClick={async () => { const j = await api(`/api/admin/members/${m.id}/invite`, { method: 'POST' }); copy(j.inviteLink); load(); setNotice('קישור הזמנה חדש הועתק'); }}>
                קישור הזמנה למכשיר נוסף</button>}
          <div className="row">
            <span>טוקני Muse: {m.apiTokens.length}</span>
            <button onClick={async () => {
              const j = await api(`/api/admin/members/${m.id}/api-token`, { method: 'POST', body: JSON.stringify({ label: 'Muse' }) });
              setShownToken(j.token); load();
            }}>יצירת טוקן Muse</button>
            {m.apiTokens.map((t: any) => <button key={t.id} onClick={async () => {
              await api(`/api/admin/api-tokens/${t.id}`, { method: 'DELETE' }); load();
            }}>ביטול טוקן ({t.label})</button>)}
          </div>
        </section>
      ))}
      {shownToken && <section className="panel warn"><h2>טוקן Muse חדש (מוצג פעם אחת)</h2>
        <code className="token">{shownToken}</code>
        <div className="row"><button onClick={() => copy(shownToken)}>העתקה</button>
        <button onClick={() => setShownToken('')}>סגירה</button></div></section>}
      <section className="panel"><h2>OurGroceries</h2>
        {og?.connected ? <><p>מחובר. מרכיבים נשלחים לרשימת Shopping List.</p>
          <button onClick={async () => { await api('/api/admin/og/disconnect', { method: 'POST' }); load(); }}>ניתוק</button></>
        : <><p>לא מחובר{og?.mockInDev ? ' (בפיתוח השליחה מסומלצת)' : ''}. החיבור נעשה פעם אחת על ידי המנהל.</p>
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
    </main>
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
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
