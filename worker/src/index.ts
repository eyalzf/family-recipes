import { Hono } from 'hono';
import { DIST_ASSETS } from './dist-assets';
// @ts-ignore plain-JS shared module (also used by the frontend preview)
import { baseName, normalizeName, matchKey, ogItemName, ogNote, resolveMatch, rankCandidates, singular } from '../../shared/og-match.js';

type Env = {
  DB: D1Database;
  IMAGES: R2Bucket;
  APP_SECRET: string;
  IS_DEV_WORKER?: string;
  OG_MOCK?: string;
};
type Member = { id: string; name: string; role: 'editor' | 'admin' };
type Vars = { member: Member | null; via: 'device' | 'api' | null };

const app = new Hono<{ Bindings: Env; Variables: Vars }>();
const OG_LIST_ID = 'JAQg0zvmkisJF1bsRf1XT8';
const MAX_IMAGE_BYTES = 400 * 1024;
const MAX_IMAGES_PER_RECIPE = 4;
const MAX_TOTAL_IMAGE_BYTES = 8 * 1024 * 1024 * 1024; // stay under R2 10GB free tier

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
function randToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256(s: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encrypt(env: Env, plain: string): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env.APP_SECRET), new TextEncoder().encode(plain));
  const pack = new Uint8Array(iv.length + ct.byteLength);
  pack.set(iv); pack.set(new Uint8Array(ct), iv.length);
  return btoa(String.fromCharCode(...pack));
}
async function decrypt(env: Env, enc: string): Promise<string> {
  const pack = Uint8Array.from(atob(enc), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: pack.slice(0, 12) }, await aesKey(env.APP_SECRET), pack.slice(12));
  return new TextDecoder().decode(pt);
}
async function setting(env: Env, key: string): Promise<string | null> {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first<{ value: string }>();
  return r?.value ?? null;
}
async function setSetting(env: Env, key: string, value: string | null) {
  if (value === null) await env.DB.prepare('DELETE FROM settings WHERE key=?').bind(key).run();
  else await env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, value).run();
}
async function audit(env: Env, recipeId: string | null, memberId: string | null, action: string, summary: string) {
  await env.DB.prepare('INSERT INTO audit(id,recipe_id,member_id,action,summary,created_at) VALUES(?,?,?,?,?,?)')
    .bind(uid(), recipeId, memberId, action, summary, now()).run();
}

// ---- auth middleware: device token or Muse API token, both Bearer ----
app.use('/api/*', async (c, next) => {
  c.set('member', null); c.set('via', null);
  const auth = c.req.header('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (token) {
    const hash = await sha256(token);
    const dev = await c.env.DB.prepare(
      'SELECT m.id,m.name,m.role,d.id AS device_id,d.last_seen_at FROM devices d JOIN members m ON m.id=d.member_id WHERE d.token_hash=?'
    ).bind(hash).first<any>();
    if (dev) {
      c.set('member', { id: dev.id, name: dev.name, role: dev.role }); c.set('via', 'device');
      // last login tracking, throttled: at most one write per device per 5 min
      if (!dev.last_seen_at || Date.now() - Date.parse(dev.last_seen_at) > 5 * 60 * 1000)
        await c.env.DB.prepare('UPDATE devices SET last_seen_at=? WHERE id=?').bind(now(), dev.device_id).run();
    } else {
      const api = await c.env.DB.prepare(
        'SELECT m.id,m.name,m.role,t.id AS token_id FROM api_tokens t JOIN members m ON m.id=t.member_id WHERE t.token_hash=? AND t.revoked_at IS NULL'
      ).bind(hash).first<any>();
      if (api) {
        c.set('member', { id: api.id, name: api.name, role: api.role }); c.set('via', 'api');
        await c.env.DB.prepare('UPDATE api_tokens SET last_used_at=? WHERE id=?').bind(now(), api.token_id).run();
      }
    }
  }
  await next();
});
const requireMember = (c: any) => c.get('member') as Member | null;
const requireAdmin = (c: any) => { const m = requireMember(c); return m && m.role === 'admin' ? m : null; };

app.get('/api/health', (c) => c.json({ ok: true, dev: c.env.IS_DEV_WORKER === 'true', app: 'family-recipes' }));
app.get('/api/me', (c) => c.json({ member: requireMember(c), via: c.get('via') }));
app.put('/api/me', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized' }, 401);
  const { name } = await c.req.json().catch(() => ({}));
  if (!name?.trim()) return c.json({ error: 'name_required' }, 400);
  await c.env.DB.prepare('UPDATE members SET name=? WHERE id=?').bind(name.trim(), m.id).run();
  await c.env.DB.prepare('UPDATE recipes SET added_by_name=? WHERE added_by=?').bind(name.trim(), m.id).run();
  return c.json({ member: { ...m, name: name.trim() } });
});

// ---- Muse API tokens: self-service for every editor/admin ----
// Any registered member (editor or admin) manages their OWN tokens from
// their profile; admins can additionally manage others' in the family
// table. Token management requires a device session: a Muse API token
// itself must not be able to mint or revoke tokens. Anonymous: 401.
const MAX_ACTIVE_API_TOKENS = 10;
async function createApiToken(env: Env, memberId: string, label: any) {
  const token = 'fr_' + randToken();
  const id = uid();
  const cleanLabel = String(label || 'Muse').trim().slice(0, 40) || 'Muse';
  await env.DB.prepare('INSERT INTO api_tokens(id,member_id,label,token_hash,created_at) VALUES(?,?,?,?,?)')
    .bind(id, memberId, cleanLabel, await sha256(token), now()).run();
  return { id, token, label: cleanLabel };
}
const tokenRow = (t: any) => ({ id: t.id, label: t.label, createdAt: t.created_at,
  lastUsedAt: t.last_used_at || null });
function requireDeviceMember(c: any): Member | null {
  const m = requireMember(c);
  return m && c.get('via') === 'device' ? m : null;
}
app.get('/api/me/api-tokens', async (c) => {
  const m = requireDeviceMember(c);
  if (!m) return c.json({ error: 'unauthorized', message: 'צריך מכשיר רשום כדי לנהל טוקני Muse' }, 401);
  const rows = (await c.env.DB.prepare(
    'SELECT id,label,created_at,last_used_at FROM api_tokens WHERE member_id=? AND revoked_at IS NULL ORDER BY created_at DESC')
    .bind(m.id).all<any>()).results;
  return c.json({ tokens: rows.map(tokenRow) });
});
app.post('/api/me/api-tokens', async (c) => {
  const m = requireDeviceMember(c);
  if (!m) return c.json({ error: 'unauthorized', message: 'צריך מכשיר רשום כדי ליצור טוקן Muse' }, 401);
  const active = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM api_tokens WHERE member_id=? AND revoked_at IS NULL')
    .bind(m.id).first<any>();
  if ((active?.n || 0) >= MAX_ACTIVE_API_TOKENS)
    return c.json({ error: 'too_many_tokens',
      message: `יש כבר ${MAX_ACTIVE_API_TOKENS} טוקנים פעילים. בטלו טוקן ישן לפני יצירת חדש.` }, 400);
  const { label } = await c.req.json().catch(() => ({}));
  const created = await createApiToken(c.env, m.id, label);
  await audit(c.env, null, m.id, 'api_token_created', `${m.name} יצר/ה טוקן Muse (${created.label})`);
  return c.json({ ...created, note: 'הטוקן מוצג פעם אחת בלבד' }, 201);
});
app.delete('/api/me/api-tokens/:id', async (c) => {
  const m = requireDeviceMember(c);
  if (!m) return c.json({ error: 'unauthorized', message: 'צריך מכשיר רשום כדי לבטל טוקן Muse' }, 401);
  // own tokens only; someone else's id looks exactly like a missing one
  const upd = await c.env.DB.prepare(
    'UPDATE api_tokens SET revoked_at=? WHERE id=? AND member_id=? AND revoked_at IS NULL')
    .bind(now(), c.req.param('id'), m.id).run();
  if (!upd.meta.changes) return c.json({ error: 'not_found' }, 404);
  await audit(c.env, null, m.id, 'api_token_revoked', `${m.name} ביטל/ה טוקן Muse`);
  return c.json({ ok: true });
});

// ---- invites: single-use, per-device registration ----
app.post('/api/invite/peek', async (c) => {
  const { token } = await c.req.json().catch(() => ({}));
  if (!token) return c.json({ error: 'token_required' }, 400);
  const inv = await c.env.DB.prepare(
    'SELECT i.status,m.name,m.role FROM invites i JOIN members m ON m.id=i.member_id WHERE i.token_hash=?'
  ).bind(await sha256(token)).first<any>();
  if (!inv || inv.status !== 'pending') return c.json({ error: 'invite_used' }, 410);
  return c.json({ presetName: inv.name, role: inv.role });
});
app.post('/api/invite/consume', async (c) => {
  const { token, name, deviceLabel } = await c.req.json().catch(() => ({}));
  if (!token) return c.json({ error: 'token_required' }, 400);
  const inv = await c.env.DB.prepare('SELECT * FROM invites WHERE token_hash=?').bind(await sha256(token)).first<any>();
  if (!inv || inv.status !== 'pending') return c.json({ error: 'invite_used' }, 410);
  // consume atomically: only succeeds if still pending
  const upd = await c.env.DB.prepare(
    "UPDATE invites SET status='consumed', consumed_at=?, token_enc='' WHERE id=? AND status='pending'"
  ).bind(now(), inv.id).run();
  if (!upd.meta.changes) return c.json({ error: 'invite_used' }, 410);
  if (name?.trim()) await c.env.DB.prepare('UPDATE members SET name=? WHERE id=?').bind(name.trim(), inv.member_id).run();
  const deviceToken = randToken();
  await c.env.DB.prepare('INSERT INTO devices(id,member_id,token_hash,label,created_at,last_seen_at) VALUES(?,?,?,?,?,?)')
    .bind(uid(), inv.member_id, await sha256(deviceToken), deviceLabel || null, now(), now()).run();
  const m = await c.env.DB.prepare('SELECT id,name,role FROM members WHERE id=?').bind(inv.member_id).first<Member>();
  await audit(c.env, null, inv.member_id, 'device_enrolled', `${m?.name} חיבר/ה מכשיר חדש`);
  return c.json({ deviceToken, member: m });
});

// ---- device pairing codes: enroll another browser as yourself ----
// A registered member generates a 6-digit code (5 min, single-use, one
// active per member, stored hashed with APP_SECRET as salt). The anonymous
// browser redeems it and becomes a registered device for that member.
// Wrong guesses are rate-limited per IP: 5 failures lock redeem for 10 min.
const PAIRING_TTL_MS = 5 * 60 * 1000;
const PAIRING_MAX_FAILURES = 5;
const PAIRING_LOCK_MS = 10 * 60 * 1000;
const pairingHash = (env: Env, code: string) => sha256(`${env.APP_SECRET}:pairing:${code}`);
app.post('/api/pairing/code', async (c) => {
  const m = requireMember(c);
  if (!m || c.get('via') !== 'device') return c.json({ error: 'unauthorized' }, 401);
  // new code replaces any previous active one for this member
  await c.env.DB.prepare("UPDATE pairing_codes SET status='revoked' WHERE member_id=? AND status='pending'")
    .bind(m.id).run();
  for (let attempt = 0; attempt < 20; attempt++) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
    const code = String(n).padStart(6, '0');
    const hash = await pairingHash(c.env, code);
    // avoid colliding with another member's active code
    const clash = await c.env.DB.prepare(
      "SELECT id FROM pairing_codes WHERE code_hash=? AND status='pending' AND expires_at>?")
      .bind(hash, now()).first<any>();
    if (clash) continue;
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
    await c.env.DB.prepare(
      'INSERT INTO pairing_codes(id,member_id,code_hash,status,expires_at,created_at) VALUES(?,?,?,?,?,?)')
      .bind(uid(), m.id, hash, 'pending', expiresAt, now()).run();
    await audit(c.env, null, m.id, 'pairing_code_created', `${m.name} יצר/ה קוד חיבור למכשיר נוסף`);
    return c.json({ code, expiresAt, ttlSeconds: PAIRING_TTL_MS / 1000 });
  }
  return c.json({ error: 'pairing_unavailable', message: 'לא הצלחנו ליצור קוד, נסו שוב' }, 500);
});
app.post('/api/pairing/redeem', async (c) => {
  const { code, deviceLabel } = await c.req.json().catch(() => ({}));
  const clean = String(code || '').replace(/\D/g, '');
  const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  // Key by subnet (/24 v4, /64 v6): egress pools and IPv6 privacy addresses
  // rotate the full address per connection, which would defeat per-IP limits.
  const ipKey = ip.includes(':') ? ip.split(':').slice(0, 4).join(':')
    : ip.split('.').slice(0, 3).join('.');
  const ipHash = await sha256(`${c.env.APP_SECRET}:pairing-ip:${ipKey}`);
  // Global backstop: rotating egress pools defeat per-IP limits entirely,
  // and this is a family app, so 10 wrong guesses in 10 min from anywhere
  // lock redeem briefly. A 6-digit code then cannot be brute-forced.
  const globalHash = await sha256(`${c.env.APP_SECRET}:pairing-ip:global`);
  const rates = (await c.env.DB.prepare('SELECT * FROM pairing_rate WHERE ip_hash IN (?,?)')
    .bind(ipHash, globalHash).all<any>()).results;
  const rate = rates.find((r) => r.ip_hash === ipHash);
  const globalRate = rates.find((r) => r.ip_hash === globalHash);
  if ([rate, globalRate].some((r) => r?.locked_until && Date.parse(r.locked_until) > Date.now()))
    return c.json({ error: 'pairing_locked', message: 'יותר מדי ניסיונות שגויים. נסו שוב בעוד כמה דקות.' }, 429);
  const bump = async (hash: string, cur: any, max: number) => {
    const windowFresh = !cur || Date.now() - Date.parse(cur.window_start) > PAIRING_LOCK_MS;
    const failures = windowFresh ? 1 : (cur.failures || 0) + 1;
    const lockedUntil = failures >= max
      ? new Date(Date.now() + PAIRING_LOCK_MS).toISOString() : null;
    await c.env.DB.prepare(
      'INSERT INTO pairing_rate(ip_hash,failures,window_start,locked_until) VALUES(?,?,?,?) ' +
      'ON CONFLICT(ip_hash) DO UPDATE SET failures=excluded.failures, window_start=excluded.window_start, locked_until=excluded.locked_until')
      .bind(hash, failures, windowFresh ? now() : cur.window_start, lockedUntil).run();
    return lockedUntil;
  };
  const fail = async () => {
    const lockedUntil = await bump(ipHash, rate, PAIRING_MAX_FAILURES)
      || await bump(globalHash, globalRate, PAIRING_MAX_FAILURES * 2);
    if (lockedUntil) {
      await audit(c.env, null, null, 'pairing_locked', 'ניסיונות חיבור שגויים חוזרים נחסמו זמנית');
      return c.json({ error: 'pairing_locked', message: 'יותר מדי ניסיונות שגויים. נסו שוב בעוד כמה דקות.' }, 429);
    }
    return c.json({ error: 'pairing_invalid', message: 'הקוד שגוי. בדקו את הספרות ונסו שוב.' }, 401);
  };
  if (clean.length !== 6) return fail();
  const row = await c.env.DB.prepare('SELECT * FROM pairing_codes WHERE code_hash=? ORDER BY created_at DESC')
    .bind(await pairingHash(c.env, clean)).first<any>();
  if (!row) return fail();
  if (row.status === 'consumed' || row.status === 'revoked')
    return c.json({ error: 'pairing_used', message: 'הקוד כבר נוצל. צרו קוד חדש במכשיר הרשום.' }, 410);
  if (row.status === 'expired' || Date.parse(row.expires_at) <= Date.now()) {
    await c.env.DB.prepare("UPDATE pairing_codes SET status='expired' WHERE id=? AND status='pending'")
      .bind(row.id).run();
    return c.json({ error: 'pairing_expired', message: 'הקוד פג תוקף. צרו קוד חדש במכשיר הרשום.' }, 410);
  }
  // consume atomically: only succeeds if still pending and unexpired
  const upd = await c.env.DB.prepare(
    "UPDATE pairing_codes SET status='consumed', consumed_at=? WHERE id=? AND status='pending' AND expires_at>?")
    .bind(now(), row.id, now()).run();
  if (!upd.meta.changes)
    return c.json({ error: 'pairing_used', message: 'הקוד כבר נוצל. צרו קוד חדש במכשיר הרשום.' }, 410);
  const deviceToken = randToken();
  await c.env.DB.prepare('INSERT INTO devices(id,member_id,token_hash,label,created_at,last_seen_at) VALUES(?,?,?,?,?,?)')
    .bind(uid(), row.member_id, await sha256(deviceToken), deviceLabel || null, now(), now()).run();
  await c.env.DB.prepare('DELETE FROM pairing_rate WHERE ip_hash=?').bind(ipHash).run();
  const m = await c.env.DB.prepare('SELECT id,name,role FROM members WHERE id=?').bind(row.member_id).first<Member>();
  await audit(c.env, null, row.member_id, 'device_paired', `${m?.name} חיבר/ה דפדפן נוסף עם קוד חיבור`);
  return c.json({ deviceToken, member: m });
});

// ---- recipes ----
type RecipeData = any;
// Purchase relevance (Eyal 2026-12-28): the shopping sheet shows only numeric
// purchase quantities (2 יחידות / 500 גרם / 1 חבילה). Cooking measures
// (spoon/cup) are not buyable, so they never reach the popup or the
// OurGroceries note. purchaseQty=null means: list the item, show no portion.
// Explicit fields win; when absent, derive from the cooking quantity/unit.
const COOKING_UNITS = new Set(['כף', 'כפות', 'כפית', 'כפיות', 'כוס', 'כוסות', 'קורט', 'חופן']);
const PURCHASE_UNITS = new Set(['יחידה', 'יחידות', 'חבילה', 'חבילות', 'קופסה', 'קופסאות', 'צרור',
  'גביע', 'שקית', 'בקבוק', 'צנצנת', 'ראש', 'ראשים', 'גבעולים', 'ענפים', 'ק"ג', 'קג', 'ליטר']);
function normalizePurchase(i: any, quantity: number | null): { qty: number | null; unit: string } {
  if (i.purchaseQty !== undefined) { // explicit: number, or null = no purchase portion
    const qty = i.purchaseQty != null && i.purchaseQty !== '' ? Number(i.purchaseQty) : null;
    const unit = String(i.purchaseUnit || '').trim();
    if (qty == null || !(qty > 0) || COOKING_UNITS.has(unit)) return { qty: null, unit: '' };
    return { qty, unit: unit || 'יחידות' };
  }
  if (quantity == null || !(quantity > 0)) return { qty: null, unit: '' };
  const unit = String(i.unit || '').trim();
  if (COOKING_UNITS.has(unit)) return { qty: null, unit: '' };
  if (unit === 'גרם') return quantity >= 50 ? { qty: quantity, unit } : { qty: null, unit: '' };
  if (unit === 'מ"ל') return quantity >= 100 ? { qty: quantity, unit } : { qty: null, unit: '' };
  if (PURCHASE_UNITS.has(unit)) return { qty: Math.ceil(quantity), unit };
  return { qty: null, unit: '' };
}
function recipeRow(r: any, memberNames: Record<string, string>) {
  const data = JSON.parse(r.data);
  return { id: r.id, ...data, addedBy: r.added_by,
    // attribution survives member removal via the added_by_name snapshot
    addedByName: (r.added_by ? memberNames[r.added_by] : null) || r.added_by_name || null,
    demo: !!r.demo, createdAt: r.created_at, updatedAt: r.updated_at };
}
async function memberNameMap(env: Env) {
  const rows = (await env.DB.prepare('SELECT id,name FROM members').all<any>()).results;
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}
function normalizeRecipe(input: any): RecipeData {
  const freeze = input.freeze || {};
  return {
    title: String(input.title || '').trim(),
    category: input.category || 'עיקריות',
    description: input.description || '',
    prepMinutes: input.prepMinutes != null ? Number(input.prepMinutes) : null,
    servings: Number(input.servings) || 4,
    servingsUnit: input.servingsUnit || 'מנות',
    glutenFree: !!input.glutenFree,
    vegetarian: !!input.vegetarian,
    ingredients: Array.isArray(input.ingredients) ? input.ingredients.map((i: any) => {
      const quantity = i.quantity != null && i.quantity !== '' ? Number(i.quantity) : null;
      const purchase = normalizePurchase(i, quantity);
      return {
        name: String(i.name || '').trim(), quantity,
        unit: i.unit || '', note: i.note || '', glutenFreeRequired: !!i.glutenFreeRequired,
        purchaseQty: purchase.qty, purchaseUnit: purchase.unit,
      };
    }).filter((i: any) => i.name) : [],
    steps: Array.isArray(input.steps) ? input.steps.map(String).filter(Boolean) : [],
    scalingGuidance: input.scalingGuidance || '',
    adaptations: Array.isArray(input.adaptations) ? input.adaptations : [],
    freeze: {
      mode: ['planned', 'available', 'none'].includes(freeze.mode) ? freeze.mode : 'none',
      howToFreeze: freeze.howToFreeze || '', serveFromFrozen: freeze.serveFromFrozen || '',
      storageDuration: freeze.storageDuration || '', supplies: Array.isArray(freeze.supplies) ? freeze.supplies : [],
      noneReason: freeze.noneReason || '',
    },
    images: Array.isArray(input.images) ? input.images.filter((k: any) => typeof k === 'string') : [],
    imageAttribution: sanitizeAttribution(input.imageAttribution),
    sourceUrl: input.sourceUrl || '',
  };
}
// Every recipe must have a visual. Attribution metadata travels with the
// recipe so curated free photos keep their credit (Pexels/Pixabay/source).
function sanitizeAttribution(a: any): any {
  if (!a || typeof a !== 'object') return null;
  const clean = (v: any) => (typeof v === 'string' ? v.slice(0, 300) : '');
  const out = { source: clean(a.source), photographer: clean(a.photographer),
    pageUrl: clean(a.pageUrl), license: clean(a.license) };
  return out.source || out.photographer || out.pageUrl ? out : null;
}
async function storeImage(env: Env, recipeId: string, bytes: Uint8Array, contentType: string): Promise<string> {
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw Object.assign(new Error('image_too_large'), { status: 400 });
  const total = await env.DB.prepare('SELECT COALESCE(SUM(size_bytes),0) AS s FROM images').first<any>();
  if ((total?.s || 0) + bytes.byteLength > MAX_TOTAL_IMAGE_BYTES) throw Object.assign(new Error('storage_cap'), { status: 400 });
  const ext = contentType === 'image/svg+xml' ? 'svg' : contentType === 'image/png' ? 'png' : 'jpg';
  const key = `${recipeId}/${uid()}.${ext}`;
  await env.IMAGES.put(key, bytes, { httpMetadata: { contentType } });
  await env.DB.prepare('INSERT INTO images(key,recipe_id,size_bytes,created_at) VALUES(?,?,?,?)')
    .bind(key, recipeId, bytes.byteLength, now()).run();
  return key;
}
// Delete image objects from R2 and their accounting rows together, so the
// storage total never counts objects that are gone (or vice versa).
async function deleteImageKeys(env: Env, keys: string[]): Promise<void> {
  const unique = [...new Set(keys.filter((k) => typeof k === 'string' && k))];
  if (!unique.length) return;
  await env.IMAGES.delete(unique);
  await env.DB.prepare(`DELETE FROM images WHERE key IN (${unique.map(() => '?').join(',')})`)
    .bind(...unique).run();
}
// Remove every image belonging to a recipe: accounting rows, keys referenced
// in the recipe data, and any orphaned objects under the recipe's R2 prefix.
async function deleteRecipeImages(env: Env, recipeId: string, dataImages: unknown): Promise<void> {
  const keys = new Set<string>();
  const rows = (await env.DB.prepare('SELECT key FROM images WHERE recipe_id=?').bind(recipeId).all<any>()).results;
  for (const r of rows) keys.add(r.key);
  if (Array.isArray(dataImages))
    for (const k of dataImages) if (typeof k === 'string' && k.startsWith(`${recipeId}/`)) keys.add(k);
  let cursor: string | undefined;
  do {
    const page = await env.IMAGES.list({ prefix: `${recipeId}/`, cursor });
    for (const obj of page.objects) keys.add(obj.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  await deleteImageKeys(env, [...keys]);
}
function decodeImageBody(body: any): { bytes: Uint8Array; contentType: string } | null {
  if (!body?.imageBase64 || typeof body.imageBase64 !== 'string') return null;
  const bytes = Uint8Array.from(atob(body.imageBase64), (ch) => ch.charCodeAt(0));
  return { bytes, contentType: body.imageContentType || 'image/jpeg' };
}
const IMAGE_REQUIRED = { error: 'image_required',
  message: 'כל מתכון חייב תמונה אמיתית של המנה: צרפו תמונה (imageBase64)' };
const FIELD_LABELS: Record<string, string> = {
  title: 'שם', category: 'קטגוריה', description: 'תיאור', prepMinutes: 'זמן הכנה', servings: 'מנות',
  servingsUnit: 'יחידת מנות', glutenFree: 'ללא גלוטן', vegetarian: 'צמחוני', ingredients: 'מרכיבים',
  steps: 'שלבי הכנה', scalingGuidance: 'הנחיות שינוי מנות', adaptations: 'התאמות', freeze: 'מצב הקפאה', images: 'תמונות',
  imageAttribution: 'קרדיט תמונה',
};
function diffSummary(oldD: any, newD: any): string {
  const changed: string[] = [];
  for (const k of Object.keys(FIELD_LABELS)) {
    if (JSON.stringify(oldD?.[k]) !== JSON.stringify(newD?.[k])) {
      if (k === 'servings') changed.push(`מנות: ${oldD.servings} ← ${newD.servings}`);
      else if (k === 'title') changed.push(`שם: ${oldD.title} ← ${newD.title}`);
      else changed.push(FIELD_LABELS[k]);
    }
  }
  return changed.length ? `שונה: ${changed.join(', ')}` : 'נשמר ללא שינוי';
}
async function insertRecipe(env: Env, data: RecipeData, addedBy: string | null, demo = 0, addedByName: string | null = null): Promise<string> {
  const id = uid();
  await env.DB.prepare(`INSERT INTO recipes(id,title,category,gluten_free,vegetarian,prep_minutes,has_freeze,added_by,added_by_name,demo,data,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, data.title, data.category, data.glutenFree ? 1 : 0, data.vegetarian ? 1 : 0,
    data.prepMinutes, data.freeze.mode !== 'none' ? 1 : 0, addedBy, addedByName, demo, JSON.stringify(data), now(), now()).run();
  return id;
}

app.get('/api/recipes', async (c) => {
  const q = c.req.query();
  const where: string[] = []; const binds: any[] = [];
  if (q.q) { where.push('(title LIKE ? OR data LIKE ?)'); binds.push(`%${q.q}%`, `%${q.q}%`); }
  if (q.category) { where.push('category=?'); binds.push(q.category); }
  if (q.glutenFree === '1') where.push('gluten_free=1');
  if (q.vegetarian === '1') where.push('vegetarian=1');
  if (q.hasFreeze === '1') where.push('has_freeze=1');
  if (q.maxTime) { where.push('prep_minutes IS NOT NULL AND prep_minutes<=?'); binds.push(Number(q.maxTime)); }
  if (q.addedBy) { where.push('added_by=?'); binds.push(q.addedBy); }
  const sql = `SELECT * FROM recipes ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT 500`;
  const rows = (await c.env.DB.prepare(sql).bind(...binds).all<any>()).results;
  const names = await memberNameMap(c.env);
  return c.json({ recipes: rows.map((r) => recipeRow(r, names)) });
});
app.get('/api/members/public', async (c) => {
  const rows = (await c.env.DB.prepare('SELECT id,name FROM members ORDER BY name').all<any>()).results;
  return c.json({ members: rows });
});
app.get('/api/recipes/:id', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM recipes WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!r) return c.json({ error: 'not_found' }, 404);
  const names = await memberNameMap(c.env);
  const history = (await c.env.DB.prepare('SELECT * FROM audit WHERE recipe_id=? ORDER BY created_at DESC LIMIT 100')
    .bind(r.id).all<any>()).results.map((a) => ({ id: a.id, action: a.action, summary: a.summary,
      memberName: a.member_id ? names[a.member_id] || 'חבר לשעבר' : null, createdAt: a.created_at }));
  return c.json({ recipe: recipeRow(r, names), history });
});
app.post('/api/recipes', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized', message: 'עריכה דורשת מכשיר רשום' }, 401);
  const body = await c.req.json().catch(() => ({}));
  const data = normalizeRecipe(body);
  if (!data.title) return c.json({ error: 'title_required' }, 400);
  // Mandatory visual: a real dish photo (imageBase64). The old generated
  // gradient card no longer counts as an image (Eyal, 2026-12-31).
  let image: { bytes: Uint8Array; contentType: string } | null = null;
  try { image = decodeImageBody(body); } catch { return c.json({ error: 'image_invalid' }, 400); }
  if (!image) return c.json(IMAGE_REQUIRED, 400);
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.contentType))
    return c.json({ error: 'image_invalid', message: 'התמונה חייבת להיות JPEG, PNG או WebP' }, 400);
  if (image.bytes.byteLength > MAX_IMAGE_BYTES)
    return c.json({ error: 'image_too_large', message: 'התמונה גדולה מדי אחרי דחיסה' }, 400);
  data.images = [];
  const id = await insertRecipe(c.env, data, m.id, 0, m.name);
  try {
    data.images = [await storeImage(c.env, id, image.bytes, image.contentType)];
  } catch (e: any) {
    await c.env.DB.prepare('DELETE FROM recipes WHERE id=?').bind(id).run();
    return c.json({ error: e.message || 'image_store_failed' }, e.status || 500);
  }
  await c.env.DB.prepare('UPDATE recipes SET data=? WHERE id=?').bind(JSON.stringify(data), id).run();
  await audit(c.env, id, m.id, 'created', `נוצר מתכון: ${data.title}${c.get('via') === 'api' ? ' (דרך Muse)' : ''}`);
  return c.json({ id, images: data.images }, 201);
});
app.put('/api/recipes/:id', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized', message: 'עריכה דורשת מכשיר רשום' }, 401);
  const r = await c.env.DB.prepare('SELECT * FROM recipes WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!r) return c.json({ error: 'not_found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const data = normalizeRecipe(body);
  if (!data.title) return c.json({ error: 'title_required' }, 400);
  const old = JSON.parse(r.data);
  data.images = data.images.length ? data.images : old.images || [];
  if (!data.imageAttribution) data.imageAttribution = old.imageAttribution || null;
  let image: { bytes: Uint8Array; contentType: string } | null = null;
  try { image = decodeImageBody(body); } catch { return c.json({ error: 'image_invalid' }, 400); }
  // replaceImage: the uploaded photo replaces the primary image; the old
  // primary's R2 object + row are deleted once the edit is saved.
  if (image && !['image/jpeg', 'image/png', 'image/webp'].includes(image.contentType))
    return c.json({ error: 'image_invalid', message: 'התמונה חייבת להיות JPEG, PNG או WebP' }, 400);
  const replacedKey: string | null =
    image && body.replaceImage === true && data.images.length ? data.images[0] : null;
  if (image) {
    if (!replacedKey && data.images.length >= MAX_IMAGES_PER_RECIPE)
      return c.json({ error: 'too_many_images', message: `עד ${MAX_IMAGES_PER_RECIPE} תמונות למתכון` }, 400);
    try {
      const key = await storeImage(c.env, r.id, image.bytes, image.contentType);
      data.images = replacedKey ? [key, ...data.images.slice(1)] : [...data.images, key];
    } catch (e: any) { return c.json({ error: e.message || 'image_store_failed' }, e.status || 500); }
  } else if (!data.images.length) {
    // An edit may not leave a recipe imageless either.
    return c.json(IMAGE_REQUIRED, 400);
  }
  await c.env.DB.prepare(`UPDATE recipes SET title=?,category=?,gluten_free=?,vegetarian=?,prep_minutes=?,has_freeze=?,data=?,updated_at=? WHERE id=?`)
    .bind(data.title, data.category, data.glutenFree ? 1 : 0, data.vegetarian ? 1 : 0, data.prepMinutes,
      data.freeze.mode !== 'none' ? 1 : 0, JSON.stringify(data), now(), r.id).run();
  // Clean up images this edit dropped or replaced (R2 object + row).
  const dropped = (old.images || []).filter((k: string) =>
    typeof k === 'string' && k.startsWith(`${r.id}/`) && !data.images.includes(k));
  if (dropped.length) {
    try { await deleteImageKeys(c.env, dropped); }
    catch (e) { console.error('image cleanup failed', r.id, dropped, e); }
  }
  await audit(c.env, r.id, m.id, 'updated', diffSummary(JSON.parse(r.data), data) + (c.get('via') === 'api' ? ' (דרך Muse)' : ''));
  return c.json({ ok: true, images: data.images });
});
app.delete('/api/recipes/:id', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized' }, 401);
  const r = await c.env.DB.prepare('SELECT * FROM recipes WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!r) return c.json({ error: 'not_found' }, 404);
  if (m.role !== 'admin' && r.added_by !== m.id) return c.json({ error: 'forbidden' }, 403);
  // Images go with the recipe (R2 objects + accounting rows). Audit history
  // is kept by design: the deletion itself is recorded below.
  let dataImages: unknown = [];
  try { dataImages = JSON.parse(r.data).images; } catch { /* rows + prefix still cleaned */ }
  try { await deleteRecipeImages(c.env, r.id, dataImages); }
  catch (e) { console.error('recipe image cleanup failed', r.id, e);
    return c.json({ error: 'image_cleanup_failed', message: 'מחיקת התמונות נכשלה, המתכון לא נמחק' }, 500); }
  await c.env.DB.prepare('DELETE FROM recipes WHERE id=?').bind(r.id).run();
  await audit(c.env, r.id, m.id, 'deleted', `נמחק מתכון: ${r.title}`);
  return c.json({ ok: true });
});

// ---- images (R2, hard caps to stay in free tier) ----
app.post('/api/recipes/:id/images', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized' }, 401);
  const r = await c.env.DB.prepare('SELECT * FROM recipes WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!r) return c.json({ error: 'not_found' }, 404);
  const data = JSON.parse(r.data);
  if ((data.images || []).length >= MAX_IMAGES_PER_RECIPE) return c.json({ error: 'too_many_images', message: `עד ${MAX_IMAGES_PER_RECIPE} תמונות למתכון` }, 400);
  const { base64, contentType, attribution } = await c.req.json().catch(() => ({}));
  if (!base64) return c.json({ error: 'image_required' }, 400);
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0)); }
  catch { return c.json({ error: 'image_invalid' }, 400); }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType || 'image/jpeg'))
    return c.json({ error: 'image_invalid', message: 'התמונה חייבת להיות JPEG, PNG או WebP' }, 400);
  if (bytes.byteLength > MAX_IMAGE_BYTES) return c.json({ error: 'image_too_large', message: 'התמונה גדולה מדי אחרי דחיסה' }, 400);
  let key: string;
  try { key = await storeImage(c.env, r.id, bytes, contentType || 'image/jpeg'); }
  catch (e: any) { return c.json({ error: e.message || 'image_store_failed',
    message: e.message === 'storage_cap' ? 'הגענו לתקרת האחסון החינמית' : undefined }, e.status || 500); }
  data.images = [...(data.images || []), key];
  const attr = sanitizeAttribution(attribution);
  if (attr) data.imageAttribution = attr;
  await c.env.DB.prepare('UPDATE recipes SET data=?,updated_at=? WHERE id=?').bind(JSON.stringify(data), now(), r.id).run();
  await audit(c.env, r.id, m.id, 'updated', 'שונה: תמונות');
  return c.json({ key });
});
app.get('/api/images/:recipeId/:file', async (c) => {
  const obj = await c.env.IMAGES.get(`${c.req.param('recipeId')}/${c.req.param('file')}`);
  if (!obj) return c.text('not found', 404);
  return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } });
});

// ---- OurGroceries: OAuth (admin connects once) + MCP send ----
// OG's authorization-server metadata advertises only the authorization_code
// grant, and in practice the token response carries no refresh_token, so the
// access token (expires_in ~3600) cannot be renewed silently. State is
// therefore explicit: connected / expired (stored token past its expiry, may
// still be accepted, verified by a read-only probe) / needs_reconnect (OG
// rejected the token) / not_connected. Never report green for a dead token.
type OgState = 'connected' | 'expired' | 'needs_reconnect' | 'not_connected';
type OgToken = { token: string | null; state: OgState; expiresAt: number | null;
  hasRefreshToken: boolean };
async function ogStored(env: Env): Promise<any | null> {
  const enc = await setting(env, 'og_tokens_enc');
  if (!enc) return null;
  try { return JSON.parse(await decrypt(env, enc)); } catch { return null; }
}
async function ogTryRefresh(env: Env, t: any): Promise<any | null> {
  const clientId = await setting(env, 'og_client_id');
  const resp = await fetch('https://www.ourgroceries.com/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token,
      client_id: clientId || '' }),
  }).catch(() => null);
  if (!resp?.ok) {
    await setSetting(env, 'og_refresh_error', resp ? `http_${resp.status}` : 'network');
    return null;
  }
  const nt: any = await resp.json().catch(() => null);
  if (!nt?.access_token) { await setSetting(env, 'og_refresh_error', 'no_access_token'); return null; }
  const merged = { access_token: nt.access_token, refresh_token: nt.refresh_token || t.refresh_token,
    expires_at: Date.now() + (nt.expires_in || 3600) * 1000, expires_in: nt.expires_in || null };
  await setSetting(env, 'og_tokens_enc', await encrypt(env, JSON.stringify(merged)));
  await setSetting(env, 'og_refresh_error', null);
  await setSetting(env, 'og_dead_at', null);
  return merged;
}
async function ogToken(env: Env): Promise<OgToken> {
  const t = await ogStored(env);
  if (!t?.access_token) return { token: null, state: 'not_connected', expiresAt: null, hasRefreshToken: false };
  const hasRefreshToken = !!t.refresh_token;
  const expiresAt = t.expires_at || null;
  if (expiresAt && Date.now() < expiresAt - 60000)
    return { token: t.access_token, state: 'connected', expiresAt, hasRefreshToken };
  // Past (or near) expiry: refresh proactively when a refresh token exists.
  if (hasRefreshToken) {
    const merged = await ogTryRefresh(env, t).catch(() => null);
    if (merged) return { token: merged.access_token, state: 'connected',
      expiresAt: merged.expires_at, hasRefreshToken: true };
    return { token: null, state: 'needs_reconnect', expiresAt, hasRefreshToken };
  }
  if (await setting(env, 'og_dead_at'))
    return { token: null, state: 'needs_reconnect', expiresAt, hasRefreshToken };
  // No refresh token: hand back the stored token so callers can try it; a
  // 401 from OG marks the connection needs_reconnect (ogMarkDead).
  return { token: t.access_token, state: 'expired', expiresAt, hasRefreshToken };
}
async function ogMarkDead(env: Env) { await setSetting(env, 'og_dead_at', now()); }
const ogNeedsReconnect = (c: any) => c.json({ ok: false, error: 'og_needs_reconnect',
  message: 'חיבור OurGroceries פג. המנהל צריך לחבר מחדש במסך המשפחה, ואז לנסות שוב. שום דבר לא נשלח.' }, 409);
const isOgAuthError = (e: any) => /mcp_http_(401|403)/.test(String(e?.message || e));
async function mcpCall(env: Env, accessToken: string, name: string, args: any): Promise<any> {
  let session: string | null = null; let protocol = '2025-11-25'; let seq = 0;
  async function send(method: string, params: any, notification = false): Promise<any> {
    seq += 1;
    const body: any = { jsonrpc: '2.0', method, params };
    if (!notification) body.id = seq;
    const headers: Record<string, string> = { 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': protocol,
      Authorization: `Bearer ${accessToken}` };
    if (session) headers['Mcp-Session-Id'] = session;
    const resp = await fetch('https://www.ourgroceries.com/mcp', { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' });
    session = resp.headers.get('Mcp-Session-Id') || session;
    if (notification) { await resp.text().catch(() => ''); return null; }
    const text = await resp.text();
    if (!resp.ok) throw new Error(`mcp_http_${resp.status}`);
    const parse = (s: string) => { const j = JSON.parse(s); if (j.error) throw new Error('mcp_error'); return j.result; };
    if ((resp.headers.get('content-type') || '').includes('text/event-stream')) {
      for (const line of text.split('\n')) if (line.startsWith('data:')) { const r = parse(line.slice(5).trim()); if (r) return r; }
      throw new Error('mcp_no_result');
    }
    return parse(text);
  }
  const init = await send('initialize', { protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'family-recipes', version: '1' } });
  if (init?.protocolVersion) protocol = init.protocolVersion;
  await send('notifications/initialized', {}, true);
  return send('tools/call', { name, arguments: args });
}
function extractJson(result: any): any {
  const text = result?.content?.find((x: any) => x.type === 'text')?.text;
  if (text) { try { return JSON.parse(text); } catch { /* ignore */ } }
  return result?.structuredContent || {};
}
function extractItems(result: any): any[] {
  const j = extractJson(result);
  return j.items || j.list?.items || [];
}

// ---- OurGroceries matching (Eyal 2026-12-29) ----
// Each ingredient matches an existing OG item (Shopping List + master
// history) or the user locks the match in a dialog: an existing item, or a
// new item with a category chosen only from existing OG categories (never
// create a category). Quantity goes in the name in parenthesis format;
// the note is only ללג. Locked matches persist in og_matches.
type OgCatalog = { categories: string[]; shopping: any[]; masterId: string | null };
let ogCache: { at: number; data: OgCatalog } | null = null;
async function ogCatalog(env: Env, token: string): Promise<OgCatalog> {
  if (ogCache && Date.now() - ogCache.at < 60_000) return ogCache.data;
  // get_lists returns a bare JSON array of {id,name,list_type} (verified
  // live 2026-12-29; the old {lists:[{type}]} assumption meant the master
  // list was never found and only Shopping List items could match).
  const listsJson = extractJson(await mcpCall(env, token, 'get_lists', {}));
  const lists = Array.isArray(listsJson) ? listsJson : (listsJson.lists || []);
  const masterId = lists.find((l: any) =>
    String(l.list_type || l.type || '').toLowerCase() === 'master' ||
    /master/i.test(l.name || ''))?.id || null;
  const catJson = extractJson(await mcpCall(env, token, 'get_categories', {}));
  const categories: string[] = (catJson.categories || catJson.names || [])
    .map((x: any) => (typeof x === 'string' ? x : x?.name)).filter(Boolean);
  const shopping = extractItems(await mcpCall(env, token, 'get_list_items',
    { list_id: OG_LIST_ID, active_only: false }));
  const data = { categories, shopping, masterId };
  ogCache = { at: Date.now(), data };
  return data;
}
/** Existing items relevant to these names: Shopping List + master search. */
async function ogCandidates(env: Env, token: string, catalog: OgCatalog, names: string[]) {
  const byNorm = new Map<string, { name: string; category: string | null }>();
  const add = (i: any) => {
    const name = baseName(i?.name || '');
    const key = normalizeName(name);
    if (name && key && !byNorm.has(key))
      byNorm.set(key, { name, category: i.category || null });
  };
  catalog.shopping.forEach(add);
  if (catalog.masterId && names.length) {
    // Search the (large) master/history list by ingredient words, one call.
    // name_contains is OR + substring (verified live). Add fuzzy variants
    // so plurals/typos still pull the right items into the candidate pool:
    // singular form (בצלים->בצל), drop-last-char (בצלל->בצל), and for a
    // short query a 2-char prefix (transposed typo still finds בצל).
    const baseWords = [...new Set(names.flatMap((n) =>
      normalizeName(n).split(' ').filter((w) => w.length > 1)))];
    const variants = new Set<string>();
    for (const w of baseWords) {
      variants.add(w);
      const s = singular(w); if (s !== w && s.length > 1) variants.add(s);
      if (w.length >= 4) variants.add(w.slice(0, -1));
      if (baseWords.length <= 3 && w.length >= 3) variants.add(w.slice(0, 2));
    }
    const words = [...variants].slice(0, 60);
    if (words.length) {
      const found = extractItems(await mcpCall(env, token, 'get_list_items',
        { list_id: catalog.masterId, active_only: false, name_contains: words }));
      found.forEach(add);
    }
  }
  return [...byNorm.values()];
}
async function lockedMatches(env: Env, items: any[]) {
  const keys = items.map((i) => matchKey(i.name, i.gf));
  const out = new Map<string, { ogName: string; category: string | null }>();
  if (!keys.length) return out;
  const rows = (await env.DB.prepare(
    `SELECT key,og_name,category FROM og_matches WHERE key IN (${keys.map(() => '?').join(',')})`)
    .bind(...keys).all<any>()).results;
  for (const r of rows) out.set(r.key, { ogName: r.og_name, category: r.category });
  return out;
}
function cleanShopItems(items: any): any[] {
  return (Array.isArray(items) ? items : [])
    .filter((i: any) => i?.name?.trim())
    .map((i: any) => ({
      name: String(i.name).trim().replace(/\s*ללג\s*/g, ' ').trim(),
      purchaseQty: i.purchaseQty != null && i.purchaseQty !== '' && Number(i.purchaseQty) > 0
        ? Number(i.purchaseQty) : null,
      purchaseUnit: String(i.purchaseUnit || '').trim(),
      gf: !!i.gf,
      match: i.match && typeof i.match === 'object' ? i.match : null,
    }));
}
/** Resolve every item; returns per-item match state + final OG name/note. */
async function resolveShopItems(env: Env, token: string, items: any[]) {
  const catalog = await ogCatalog(env, token);
  const candidates = await ogCandidates(env, token, catalog, items.map((i) => i.name));
  const locked = await lockedMatches(env, items);
  const active = catalog.shopping.filter((i: any) => !i.crossed_off);
  const results = items.map((item) => {
    const r = resolveMatch(item.name, item.gf, candidates, catalog.categories,
      locked.get(matchKey(item.name, item.gf)) || null);
    const finalName = ogItemName(r.ogName, item.purchaseQty, item.purchaseUnit);
    const note = ogNote(item.gf);
    const alreadyActive = active.some((a: any) =>
      normalizeName(a.name) === normalizeName(finalName) &&
      (a.note || '').trim() === note &&
      baseName(a.name) === finalName);
    return { ...item, ...r, finalName, note, alreadyActive };
  });
  return { catalog, candidates, results };
}
const ogUnreachable = (c: any) => c.json({ ok: false, error: 'og_unreachable',
  message: 'לא הצלחנו להגיע ל-OurGroceries. שום דבר לא נשלח, נסו שוב בעוד רגע.' }, 502);

// Matching preview: certainty, candidates and existing categories per item.
app.post('/api/recipes/:id/shopping/match', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized', message: 'שליחה לרשימת הקניות דורשת מכשיר רשום' }, 401);
  const { items } = await c.req.json().catch(() => ({}));
  const clean = cleanShopItems(items);
  if (!clean.length) return c.json({ error: 'no_items' }, 400);
  const og = await ogToken(c.env); const token = og.token;
  if (!token) {
    if (og.state === 'needs_reconnect') return ogNeedsReconnect(c);
    if (c.env.IS_DEV_WORKER === 'true' && c.env.OG_MOCK === '1')
      return c.json({ ok: true, mocked: true, categories: [], results: clean.map((i) => ({
        name: i.name, certain: true, source: 'mock', ogName: baseName(i.name), category: null,
        candidates: [], suggestedCategory: null,
        finalName: ogItemName(i.name, i.purchaseQty, i.purchaseUnit), note: ogNote(i.gf),
        alreadyActive: false })) });
    return c.json({ ok: false, error: 'og_not_connected',
      message: 'OurGroceries עדיין לא מחובר. בקשו מהמנהל לחבר אותו במסך המשפחה.' }, 409);
  }
  try {
    const { catalog, results } = await resolveShopItems(c.env, token, clean);
    return c.json({ ok: true, categories: catalog.categories, results });
  } catch (e: any) {
    if (isOgAuthError(e)) { await ogMarkDead(c.env); return ogNeedsReconnect(c); }
    return ogUnreachable(c);
  }
});
// Search existing OG items only (for the matching dialog).
app.post('/api/og/items/search', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized' }, 401);
  const { q } = await c.req.json().catch(() => ({}));
  const query = String(q || '').trim();
  if (query.length < 2) return c.json({ items: [] });
  const og = await ogToken(c.env); const token = og.token;
  if (!token) return og.state === 'needs_reconnect' ? ogNeedsReconnect(c)
    : c.json({ ok: false, error: 'og_not_connected', message: 'OurGroceries לא מחובר' }, 409);
  try {
    const catalog = await ogCatalog(c.env, token);
    const items = await ogCandidates(c.env, token, catalog, [query]);
    // Fuzzy ranked results (exact > prefix > containment > typo-tolerant),
    // not just substring, so בצ / בצלים / בצלל all surface בצל items.
    return c.json({ items: rankCandidates(query, items, 30) });
  } catch (e: any) {
    if (isOgAuthError(e)) { await ogMarkDead(c.env); return ogNeedsReconnect(c); }
    return ogUnreachable(c);
  }
});

app.post('/api/recipes/:id/shopping', async (c) => {
  const m = requireMember(c); if (!m) return c.json({ error: 'unauthorized', message: 'שליחה לרשימת הקניות דורשת מכשיר רשום' }, 401);
  const { items } = await c.req.json().catch(() => ({}));
  const clean = cleanShopItems(items);
  if (!clean.length) return c.json({ error: 'no_items' }, 400);
  const log = async (status: string, detail: string, payload: any) => c.env.DB.prepare(
    'INSERT INTO shopping_sends(id,recipe_id,member_id,payload,status,detail,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind(uid(), c.req.param('id'), m.id, JSON.stringify(payload), status, detail, now()).run();
  const og = await ogToken(c.env); const token = og.token;
  if (!token) {
    const payload = { listId: OG_LIST_ID, items: clean.map((i) => ({
      name: ogItemName(i.name, i.purchaseQty, i.purchaseUnit), note: ogNote(i.gf) })) };
    if (og.state === 'needs_reconnect') { await log('needs_reconnect', 'OG token expired', payload); return ogNeedsReconnect(c); }
    if (c.env.IS_DEV_WORKER === 'true' && c.env.OG_MOCK === '1') {
      await log('mock_sent', 'dev mock: OurGroceries not connected yet', payload);
      return c.json({ ok: true, mocked: true, payload, message: 'מצב פיתוח: השליחה סומלצה, OurGroceries עדיין לא מחובר' });
    }
    await log('not_connected', 'OurGroceries not connected', payload);
    return c.json({ ok: false, error: 'og_not_connected', payload,
      message: 'OurGroceries עדיין לא מחובר. בקשו מהמנהל לחבר אותו במסך המשפחה.' }, 409);
  }
  let resolved;
  try { resolved = await resolveShopItems(c.env, token, clean); }
  catch (e: any) {
    if (isOgAuthError(e)) { await ogMarkDead(c.env); return ogNeedsReconnect(c); }
    return ogUnreachable(c);
  }
  const { catalog, candidates, results } = resolved;
  const candidateByNorm = new Map(candidates.map((x) => [normalizeName(x.name), x]));
  const finalItems: any[] = [];
  const toLock: any[] = [];
  for (const r of results) {
    if (r.certain) {
      finalItems.push(r);
      continue;
    }
    // Uncertain: the client must supply a locked match from the dialog,
    // either an existing OG item or a new item in an existing category.
    const match = r.match;
    if (match?.type === 'existing' && match.ogName) {
      const hit = candidateByNorm.get(normalizeName(match.ogName));
      if (!hit) return c.json({ ok: false, error: 'match_not_existing',
        message: `הפריט "${match.ogName}" לא קיים ב-OurGroceries` }, 400);
      const lockedItem = { ...r, certain: true, source: 'locked', ogName: hit.name,
        category: hit.category, finalName: ogItemName(hit.name, r.purchaseQty, r.purchaseUnit) };
      finalItems.push(lockedItem); toLock.push(lockedItem);
    } else if (match?.type === 'new' && match.category) {
      if (!catalog.categories.includes(match.category))
        return c.json({ ok: false, error: 'category_not_existing',
          message: `הקטגוריה "${match.category}" לא קיימת ב-OurGroceries` }, 400);
      const lockedItem = { ...r, certain: true, source: 'locked', ogName: baseName(r.name),
        category: match.category, finalName: ogItemName(r.name, r.purchaseQty, r.purchaseUnit) };
      finalItems.push(lockedItem); toLock.push(lockedItem);
    } else {
      finalItems.push(r); // stays uncertain -> needs-matching response below
    }
  }
  if (finalItems.some((r) => !r.certain)) {
    return c.json({ ok: false, error: 'needs_matching',
      message: 'יש פריטים שצריך לשייך לפריט או לקטגוריה קיימים ב-OurGroceries',
      categories: catalog.categories, results: finalItems }, 409);
  }
  // Persist user locks so future sends of these ingredients are certain.
  for (const r of toLock) {
    await c.env.DB.prepare(`INSERT INTO og_matches(key,ingredient_name,gf,og_name,category,created_by,updated_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET og_name=excluded.og_name,
      category=excluded.category, updated_at=excluded.updated_at`)
      .bind(matchKey(r.name, r.gf), r.name, r.gf ? 1 : 0, r.ogName, r.category, m.id, now()).run();
  }
  const payload = { listId: OG_LIST_ID, items: finalItems.map((r) => ({
    name: r.finalName, note: r.note, category: r.category })) };
  const toAdd = finalItems.filter((r) => !r.alreadyActive);
  try {
    if (toAdd.length) {
      await mcpCall(c.env, token, 'edit_items', { operations: toAdd.map((r) => ({
        action: 'add', list_id: OG_LIST_ID, name: r.finalName,
        ...(r.note ? { note: r.note } : {}),
        ...(r.category ? { category: r.category } : {}) })) });
      ogCache = null;
    }
    await log('sent', `added=${toAdd.length} skipped_duplicates=${finalItems.length - toAdd.length}`, payload);
    return c.json({ ok: true, added: toAdd.length,
      skippedDuplicates: finalItems.length - toAdd.length, payload });
  } catch (e: any) {
    if (isOgAuthError(e)) { await ogMarkDead(c.env); await log('needs_reconnect', 'OG token rejected on send', payload); return ogNeedsReconnect(c); }
    await log('failed', String(e?.message || e), payload);
    return c.json({ ok: false, error: 'og_send_failed', payload,
      message: 'השליחה ל-OurGroceries נכשלה. בדקו את הרשימה לפני ניסיון נוסף.' }, 502);
  }
});
// ---- admin ----
app.get('/api/admin/members', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const members = (await c.env.DB.prepare('SELECT * FROM members ORDER BY created_at').all<any>()).results;
  const devices = (await c.env.DB.prepare('SELECT id,member_id,label,created_at,last_seen_at FROM devices').all<any>()).results;
  const invites = (await c.env.DB.prepare("SELECT * FROM invites WHERE status='pending'").all<any>()).results;
  const tokens = (await c.env.DB.prepare('SELECT id,member_id,label,created_at,last_used_at,revoked_at FROM api_tokens').all<any>()).results;
  const origin = new URL(c.req.url).origin;
  const out = [];
  for (const m of members) {
    const inv = invites.find((i) => i.member_id === m.id);
    let inviteLink: string | null = null;
    if (inv?.token_enc) { try { inviteLink = `${origin}/?invite=${await decrypt(c.env, inv.token_enc)}`; } catch { /* ignore */ } }
    const myDevices = devices.filter((d) => d.member_id === m.id);
    const lastLogin = myDevices.reduce((max: string | null, d: any) =>
      d.last_seen_at && (!max || d.last_seen_at > max) ? d.last_seen_at : max, null);
    out.push({ id: m.id, name: m.name, role: m.role, createdAt: m.created_at,
      devices: myDevices, deviceCount: myDevices.length, lastLogin, inviteLink,
      apiTokens: tokens.filter((t) => t.member_id === m.id && !t.revoked_at) });
  }
  return c.json({ members: out });
});
async function createInvite(env: Env, memberId: string, origin: string): Promise<string> {
  await env.DB.prepare("UPDATE invites SET status='revoked', token_enc='' WHERE member_id=? AND status='pending'").bind(memberId).run();
  const token = randToken();
  await env.DB.prepare('INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(?,?,?,?,?,?)')
    .bind(uid(), memberId, await sha256(token), await encrypt(env, token), 'pending', now()).run();
  return `${origin}/?invite=${token}`;
}
app.post('/api/admin/members', async (c) => {
  const admin = requireAdmin(c); if (!admin) return c.json({ error: 'forbidden' }, 403);
  const { name, role } = await c.req.json().catch(() => ({}));
  if (!name?.trim()) return c.json({ error: 'name_required' }, 400);
  const id = uid();
  await c.env.DB.prepare('INSERT INTO members(id,name,role,created_at) VALUES(?,?,?,?)')
    .bind(id, name.trim(), role === 'admin' ? 'admin' : 'editor', now()).run();
  const inviteLink = await createInvite(c.env, id, new URL(c.req.url).origin);
  await audit(c.env, null, admin.id, 'member_created', `נוסף חבר: ${name.trim()}`);
  return c.json({ id, inviteLink }, 201);
});
app.put('/api/admin/members/:id', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const target = await c.env.DB.prepare('SELECT * FROM members WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!target) return c.json({ error: 'not_found' }, 404);
  const { name, role } = await c.req.json().catch(() => ({}));
  if (role === 'editor' && target.role === 'admin') {
    const admins = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE role='admin'").first<any>();
    if ((admins?.n || 0) <= 1)
      return c.json({ error: 'last_admin', message: 'אי אפשר להוריד את המנהל האחרון' }, 400);
  }
  if (name?.trim()) {
    await c.env.DB.prepare('UPDATE members SET name=? WHERE id=?').bind(name.trim(), target.id).run();
    await c.env.DB.prepare('UPDATE recipes SET added_by_name=? WHERE added_by=?').bind(name.trim(), target.id).run();
  }
  if (role === 'admin' || role === 'editor')
    await c.env.DB.prepare('UPDATE members SET role=? WHERE id=?').bind(role, target.id).run();
  return c.json({ ok: true });
});
app.delete('/api/admin/members/:id', async (c) => {
  const admin = requireAdmin(c); if (!admin) return c.json({ error: 'forbidden' }, 403);
  const target = await c.env.DB.prepare('SELECT * FROM members WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!target) return c.json({ error: 'not_found' }, 404);
  if (target.id === admin.id)
    return c.json({ error: 'cannot_remove_self', message: 'אי אפשר להסיר את עצמך' }, 400);
  if (target.role === 'admin') {
    const admins = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE role='admin'").first<any>();
    if ((admins?.n || 0) <= 1)
      return c.json({ error: 'last_admin', message: 'אי אפשר להסיר את המנהל האחרון' }, 400);
  }
  // Recipes keep their attribution via the name snapshot; access is revoked.
  await c.env.DB.prepare('UPDATE recipes SET added_by_name=COALESCE(added_by_name,?), added_by=NULL WHERE added_by=?')
    .bind(target.name, target.id).run();
  await c.env.DB.prepare('DELETE FROM devices WHERE member_id=?').bind(target.id).run();
  await c.env.DB.prepare('DELETE FROM pairing_codes WHERE member_id=?').bind(target.id).run();
  await c.env.DB.prepare('DELETE FROM invites WHERE member_id=?').bind(target.id).run();
  await c.env.DB.prepare('DELETE FROM api_tokens WHERE member_id=?').bind(target.id).run();
  await c.env.DB.prepare('DELETE FROM members WHERE id=?').bind(target.id).run();
  await audit(c.env, null, admin.id, 'member_removed', `הוסר חבר: ${target.name}`);
  return c.json({ ok: true });
});
app.post('/api/admin/members/:id/invite', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const target = await c.env.DB.prepare('SELECT id FROM members WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!target) return c.json({ error: 'not_found' }, 404);
  const inviteLink = await createInvite(c.env, target.id, new URL(c.req.url).origin);
  return c.json({ inviteLink });
});
app.delete('/api/admin/devices/:id', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  await c.env.DB.prepare('DELETE FROM devices WHERE id=?').bind(c.req.param('id')).run();
  return c.json({ ok: true });
});
app.post('/api/admin/members/:id/api-token', async (c) => {
  const admin = requireAdmin(c); if (!admin) return c.json({ error: 'forbidden' }, 403);
  const target = await c.env.DB.prepare('SELECT id,name FROM members WHERE id=?').bind(c.req.param('id')).first<any>();
  if (!target) return c.json({ error: 'not_found' }, 404);
  const { label } = await c.req.json().catch(() => ({}));
  const created = await createApiToken(c.env, target.id, label);
  await audit(c.env, null, admin.id, 'api_token_created',
    `${admin.name} יצר/ה טוקן Muse עבור ${target.name} (${created.label})`);
  return c.json({ ...created, note: 'הטוקן מוצג פעם אחת בלבד' }, 201);
});
app.delete('/api/admin/api-tokens/:id', async (c) => {
  const admin = requireAdmin(c); if (!admin) return c.json({ error: 'forbidden' }, 403);
  const upd = await c.env.DB.prepare(
    'UPDATE api_tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
    .bind(now(), c.req.param('id')).run();
  if (!upd.meta.changes) return c.json({ error: 'not_found' }, 404);
  await audit(c.env, null, admin.id, 'api_token_revoked', `${admin.name} ביטל/ה טוקן Muse`);
  return c.json({ ok: true });
});
app.get('/api/admin/activity', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const names = await memberNameMap(c.env);
  const rows = (await c.env.DB.prepare('SELECT * FROM audit ORDER BY created_at DESC LIMIT 200').all<any>()).results;
  return c.json({ activity: rows.map((a) => ({ id: a.id, recipeId: a.recipe_id, action: a.action, summary: a.summary,
    memberName: a.member_id ? names[a.member_id] || 'חבר לשעבר' : null, createdAt: a.created_at })) });
});
app.get('/api/admin/storage', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const t = await c.env.DB.prepare('SELECT COALESCE(SUM(size_bytes),0) AS s, COUNT(*) AS n FROM images').first<any>();
  return c.json({ imageBytes: t?.s || 0, imageCount: t?.n || 0, capBytes: MAX_TOTAL_IMAGE_BYTES,
    maxImageBytes: MAX_IMAGE_BYTES, maxImagesPerRecipe: MAX_IMAGES_PER_RECIPE });
});
app.get('/api/admin/export', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const names = await memberNameMap(c.env);
  const recipes = (await c.env.DB.prepare('SELECT * FROM recipes ORDER BY created_at').all<any>()).results.map((r) => recipeRow(r, names));
  const members = (await c.env.DB.prepare('SELECT id,name,role,created_at FROM members').all<any>()).results;
  return new Response(JSON.stringify({ exportedAt: now(), members, recipes }, null, 2),
    { headers: { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="family-recipes-export.json"' } });
});

// ---- OurGroceries OAuth connect (admin, once) ----
// OurGroceries dynamic registration only accepts allowlisted client names
// (e.g. Muse, Claude) with their fixed redirect URIs, so this app cannot
// register itself that way. Its authorization server advertises
// client_id_metadata_document_supported, so we host a CIMD document and use
// its URL as client_id.
app.get('/oauth/client.json', (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    client_id: `${origin}/oauth/client.json`,
    client_name: 'Family Recipes',
    redirect_uris: [`${origin}/api/og/callback`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
});
app.get('/api/admin/og/status', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const og = await ogToken(c.env);
  let state: OgState = og.state;
  // Expired-but-unverified: probe read-only so status reflects reality.
  if (state === 'expired' && og.token) {
    try {
      await mcpCall(c.env, og.token, 'get_categories', {});
      state = 'connected'; // OG still accepts it past our recorded expiry
    } catch (e: any) {
      if (isOgAuthError(e)) { await ogMarkDead(c.env); state = 'needs_reconnect'; }
    }
  }
  const connectedAt = state !== 'not_connected' ? await setting(c.env, 'og_connected_at') : null;
  return c.json({ connected: state === 'connected', state, connectedAt,
    expiresAt: og.expiresAt ? new Date(og.expiresAt).toISOString() : null,
    hasRefreshToken: og.hasRefreshToken, listName: 'Shopping List',
    mockInDev: c.env.IS_DEV_WORKER === 'true' && c.env.OG_MOCK === '1', listId: OG_LIST_ID });
});
app.post('/api/admin/og/start', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const origin = new URL(c.req.url).origin;
  const redirectUri = `${origin}/api/og/callback`;
  const clientId = `${origin}/oauth/client.json`;
  await setSetting(c.env, 'og_client_id', clientId);
  const state = randToken(16);
  const verifier = randToken(48);
  const challengeBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(challengeBytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  await setSetting(c.env, 'og_oauth_pending_enc', await encrypt(c.env, JSON.stringify({ state, verifier, redirectUri })));
  const url = 'https://www.ourgroceries.com/oauth2?' + new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state,
    code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://www.ourgroceries.com',
  }).toString();
  return c.json({ url });
});
app.get('/api/og/callback', async (c) => {
  const code = c.req.query('code'); const state = c.req.query('state');
  const fail = (msg: string) => c.html(`<!doctype html><html lang="he" dir="rtl"><body style="font-family:sans-serif;padding:2rem"><h2>חיבור OurGroceries נכשל</h2><p>${msg}</p><p><a href="/">חזרה לאפליקציה</a></p></body></html>`, 400);
  const pendingEnc = await setting(c.env, 'og_oauth_pending_enc');
  if (!code || !pendingEnc) return fail('חסר קוד אישור. נסו שוב ממסך המשפחה.');
  let pending: any;
  try { pending = JSON.parse(await decrypt(c.env, pendingEnc)); } catch { return fail('מצב החיבור פג. נסו שוב.'); }
  if (pending.state !== state) return fail('בדיקת האבטחה נכשלה. נסו שוב.');
  const clientId = await setting(c.env, 'og_client_id');
  const resp = await fetch('https://www.ourgroceries.com/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: pending.redirectUri,
      client_id: clientId || '', code_verifier: pending.verifier }),
  });
  if (!resp.ok) return fail(`שרת OurGroceries החזיר שגיאה ${resp.status}.`);
  const t: any = await resp.json();
  if (!t.access_token) return fail('לא התקבל טוקן גישה.');
  await setSetting(c.env, 'og_tokens_enc', await encrypt(c.env, JSON.stringify({
    access_token: t.access_token, refresh_token: t.refresh_token || null,
    expires_at: Date.now() + (t.expires_in || 3600) * 1000, expires_in: t.expires_in || null })));
  await setSetting(c.env, 'og_dead_at', null);
  await setSetting(c.env, 'og_refresh_error', null);
  await setSetting(c.env, 'og_connected_at', new Date().toISOString());
  await setSetting(c.env, 'og_oauth_pending_enc', null);
  return c.html('<!doctype html><html lang="he" dir="rtl"><body style="font-family:sans-serif;padding:2rem"><h2>OurGroceries מחובר</h2><p>אפשר לחזור לאפליקציה ולשלוח מרכיבים לרשימת הקניות.</p><p><a href="/">חזרה לאפליקציה</a></p></body></html>');
});
app.post('/api/admin/og/disconnect', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  await setSetting(c.env, 'og_tokens_enc', null);
  await setSetting(c.env, 'og_connected_at', null);
  await setSetting(c.env, 'og_dead_at', null);
  return c.json({ ok: true });
});

// ---- shareable recipe page: /recipe/<id> with Open Graph tags ----
// Hash-fragment links never reach crawlers, so shared links use a path
// route: the Worker serves the SPA shell with per-recipe og:title /
// og:description / og:image (the recipe photo), and the SPA then loads
// the recipe from the path. Anonymous viewing is allowed, so no auth.
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;');
app.get('/recipe/:id', async (c) => {
  const shell = DIST_ASSETS['/index.html'];
  if (!shell) return c.text('not found', 404);
  const headers = { 'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate' };
  const r = await c.env.DB.prepare('SELECT * FROM recipes WHERE id=?')
    .bind(c.req.param('id')).first<any>().catch(() => null);
  if (!r) return new Response(shell.body, { status: 404, headers });
  const data = JSON.parse(r.data);
  const origin = new URL(c.req.url).origin;
  const title = String(data.title || r.title || 'מתכון');
  const description = String(data.description || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const imageKey = Array.isArray(data.images) ? data.images[0] : null;
  const image = imageKey
    ? `${origin}/api/images/${String(imageKey).split('/').map(encodeURIComponent).join('/')}`
    : `${origin}/icon-512.png`;
  const url = `${origin}/recipe/${encodeURIComponent(r.id)}`;
  const meta = [
    `<meta name="description" content="${escAttr(description)}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta property="og:site_name" content="ספר המתכונים המשפחתי" />`,
    `<meta property="og:title" content="${escAttr(title)}" />`,
    `<meta property="og:description" content="${escAttr(description)}" />`,
    `<meta property="og:image" content="${escAttr(image)}" />`,
    `<meta property="og:url" content="${escAttr(url)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escAttr(title)}" />`,
    `<meta name="twitter:description" content="${escAttr(description)}" />`,
    `<meta name="twitter:image" content="${escAttr(image)}" />`,
  ].join('\n');
  const html = shell.body
    .replace(/<title>[^<]*<\/title>/, `<title>${escAttr(title)} · ספר המתכונים המשפחתי</title>`)
    .replace('</head>', `${meta}\n</head>`);
  return new Response(html, { headers });
});

// ---- static frontend (embedded at build time) ----
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
app.get('*', (c) => {
  const path = new URL(c.req.url).pathname;
  const asset = DIST_ASSETS[path] || DIST_ASSETS['/index.html'];
  if (!asset) return c.text('not found', 404);
  const ext = path.slice(path.lastIndexOf('.'));
  // App shell, service worker and manifest must never be served stale
  // (iOS PWA especially): no-store forces a fresh fetch on every open,
  // so a new deploy is picked up immediately. Hashed /assets/* are
  // immutable and cache forever; icons revalidate.
  const noStore = path === '/' || path === '/index.html' || path === '/sw.js'
    || path === '/manifest.webmanifest' || !DIST_ASSETS[path];
  const headers: Record<string, string> = {
    'Content-Type': MIME[ext] || 'text/html; charset=utf-8',
    'Cache-Control': path.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : noStore ? 'no-store, no-cache, must-revalidate' : 'no-cache',
  };
  if (path === '/sw.js') headers['Service-Worker-Allowed'] = '/';
  if (asset.encoding === 'base64') {
    return new Response(Uint8Array.from(atob(asset.body), (ch) => ch.charCodeAt(0)), { headers });
  }
  return new Response(asset.body, { headers });
});

export default app;
