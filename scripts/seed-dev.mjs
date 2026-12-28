// Dev bootstrap: generates APP_SECRET + admin invite + seed SQL into /tmp.
// Run once against a fresh dev D1. Never commit the /tmp outputs.
import { createHash, createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const secret = randomBytes(32).toString('base64url');
const inviteToken = randomBytes(32).toString('base64url');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
function encrypt(plain) {
  const key = createHash('sha256').update(secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, ct, cipher.getAuthTag()]).toString('base64');
}
const esc = (s) => `'${String(s).replace(/'/g, "''")}'`;
const now = new Date().toISOString();
const adminId = randomUUID();
const lines = [
  `INSERT INTO members(id,name,role,created_at) VALUES(${esc(adminId)},'אייל','admin',${esc(now)})`,
  `INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(${esc(randomUUID())},${esc(adminId)},${esc(sha256(inviteToken))},${esc(encrypt(inviteToken))},'pending',${esc(now)})`,
];
const seed = JSON.parse(readFileSync(new URL('../seed-demo.json', import.meta.url), 'utf8'));
for (const r of seed) {
  const data = { ...r, images: [], sourceUrl: '' };
  lines.push(`INSERT INTO recipes(id,title,category,gluten_free,vegetarian,prep_minutes,has_freeze,added_by,demo,data,created_at,updated_at) VALUES(${esc(randomUUID())},${esc(r.title)},${esc(r.category)},${r.glutenFree ? 1 : 0},${r.vegetarian ? 1 : 0},${r.prepMinutes ?? 'NULL'},${r.freeze.mode !== 'none' ? 1 : 0},${esc(adminId)},1,${esc(JSON.stringify(data))},${esc(now)},${esc(now)})`);
}
writeFileSync('/tmp/fr-seed.sql', lines.join(';\n') + ';\n');
writeFileSync('/tmp/fr-app-secret.txt', secret);
writeFileSync('/tmp/fr-admin-invite.txt', `https://family-recipes-dev.eyalzf.workers.dev/?invite=${inviteToken}\n`);
console.log(`seed SQL: ${lines.length} statements, admin ${adminId}`);
writeFileSync('/tmp/fr-seed.json', JSON.stringify({ adminId, inviteHash: sha256(inviteToken), inviteEnc: encrypt(inviteToken), now, recipes: seed }));
