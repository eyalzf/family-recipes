#!/usr/bin/env python3
"""Live verification of the dev deployment. Creates a throwaway admin member
directly in D1, exercises invite/edit/audit/shopping/Muse-token flows over
HTTP, then cleans up. Prints no secrets."""
import hashlib, json, subprocess, sys, urllib.request, urllib.error, uuid
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

BASE = "https://family-recipes-dev.eyalzf.workers.dev"
ACCOUNT_ID = "3903e7cd24b94405b411952b3bcaf749"
DB_ID = "35f6331b-e767-41a5-abe5-6bb00bc57029"
results = []
def check(name, cond, extra=""):
    results.append((name, bool(cond), extra))
    print(("PASS " if cond else "FAIL ") + name + (f" {extra}" if extra else ""))

def http(method, path, body=None, token=None):
    cmd = ["curl", "-s", "-w", "\n%{http_code}", "-X", method, BASE + path,
           "-H", "Content-Type: application/json"]
    if token: cmd += ["-H", f"Authorization: Bearer {token}"]
    if body is not None: cmd += ["-d", json.dumps(body, ensure_ascii=False)]
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    text, _, code = out.rpartition("\n")
    return int(code), json.loads(text or "{}")

def d1(sql, params):
    body = json.dumps({"sql": sql, "params": params}).encode()
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/d1/database/{DB_ID}/query",
        data=body, headers={"Content-Type": "application/json"}, method="POST")
    add_surrogate_to_request(req, "custom.cloudflare", entry_name="access_token", allowed_hosts=["api.cloudflare.com"])
    with urllib.request.urlopen(req, timeout=30) as r:
        return read_json_response(r)

# throwaway admin + invite (encrypted with the dev APP_SECRET via node helper)
secret = open("/tmp/fr-app-secret.txt").read().strip()
node = subprocess.run(["node", "-e", """
const {createHash,createCipheriv,randomBytes}=require('crypto');
const secret=process.argv[1]; const token=randomBytes(32).toString('base64url');
const key=createHash('sha256').update(secret).digest(); const iv=randomBytes(12);
const c=createCipheriv('aes-256-gcm',key,iv);
const ct=Buffer.concat([c.update(token,'utf8'),c.final()]);
const enc=Buffer.concat([iv,ct,c.getAuthTag()]).toString('base64');
console.log(JSON.stringify({token,enc,hash:createHash('sha256').update(token).digest('hex')}));
""", secret], capture_output=True, text=True, check=True)
inv = json.loads(node.stdout)
member_id = str(uuid.uuid4()); now = "2026-12-28T00:00:00.000Z"
d1("INSERT INTO members(id,name,role,created_at) VALUES(?,?,?,?)", [member_id, "בודק", "admin", now])
d1("INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(?,?,?,?,?,?)",
   [str(uuid.uuid4()), member_id, inv["hash"], inv["enc"], "pending", now])

try:
    s, j = http("GET", "/api/health"); check("health dev", s == 200 and j.get("dev") is True)
    s, j = http("GET", "/api/recipes"); check("anonymous browse", s == 200 and len(j["recipes"]) >= 8, f"count={len(j.get('recipes',[]))}")
    s, j = http("GET", "/api/recipes?hasFreeze=1"); check("filter hasFreeze", s == 200 and all(r["freeze"]["mode"] != "none" for r in j["recipes"]) and len(j["recipes"]) == 4)
    s, j = http("POST", "/api/recipes", {"title": "x"}); check("anonymous edit blocked", s == 401)
    s, j = http("POST", "/api/invite/peek", {"token": inv["token"]}); check("invite peek", s == 200 and j.get("presetName") == "בודק")
    s, j = http("POST", "/api/invite/consume", {"token": inv["token"], "name": "בודק", "deviceLabel": "verify"})
    check("invite consume", s == 200 and j.get("deviceToken"))
    device = j["deviceToken"]
    s, j = http("POST", "/api/invite/consume", {"token": inv["token"], "name": "בודק"})
    check("second open rejected (anonymous)", s == 410 and j.get("error") == "invite_used")
    s, j = http("GET", "/api/me", token=device); check("device identity", j.get("member", {}).get("name") == "בודק")
    # create + edit + audit
    recipe = {"title": "מתכון בדיקה", "category": "עיקריות", "servings": 4, "servingsUnit": "מנות",
              "ingredients": [{"name": "פירורי לחם", "quantity": 1, "unit": "כוס", "glutenFreeRequired": True}],
              "steps": ["מערבבים"], "freeze": {"mode": "planned", "howToFreeze": "מקפיאים", "serveFromFrozen": "מחממים",
              "storageDuration": "חודש", "supplies": ["שקיות הקפאה"]}}
    s, j = http("POST", "/api/recipes", recipe, token=device); check("create recipe", s == 201)
    rid = j["id"]
    recipe["servings"] = 8
    s, j = http("PUT", f"/api/recipes/{rid}", recipe, token=device); check("edit recipe", s == 200)
    s, j = http("GET", f"/api/recipes/{rid}")
    hist = j.get("history", [])
    check("audit history with servings diff", any("מנות" in h["summary"] for h in hist), str([h["summary"] for h in hist]))
    # shopping mocked send + payload shape (ללג in note only)
    s, j = http("POST", f"/api/recipes/{rid}/shopping",
                {"items": [{"name": "פירורי לחם", "note": "2 כוסות · ללג"}, {"name": "שקיות הקפאה", "note": "להקפאה"}]}, token=device)
    check("shopping mock send", s == 200 and j.get("mocked") is True and j["payload"]["listId"] == "JAQg0zvmkisJF1bsRf1XT8")
    check("ללג in note only", all("ללג" not in i["name"] for i in j["payload"]["items"]))
    s, j = http("POST", f"/api/recipes/{rid}/shopping", {"items": [{"name": "x", "note": ""}]})
    check("anonymous shopping blocked", s == 401)
    # Muse API token: create, use, revoke
    s, j = http("POST", f"/api/admin/members/{member_id}/api-token", {"label": "verify"}, token=device)
    check("api token create", s == 201 and j.get("token", "").startswith("fr_"))
    api_token, token_id = j["token"], j["id"]
    s, j = http("POST", "/api/recipes", {**recipe, "title": "מתכון מ-Muse"}, token=api_token)
    check("Muse api create", s == 201); rid2 = j["id"]
    s, j = http("DELETE", f"/api/admin/api-tokens/{token_id}", token=device); check("api token revoke", s == 200)
    s, j = http("POST", "/api/recipes", {**recipe, "title": "y"}, token=api_token)
    check("revoked token rejected", s == 401)
    # admin views
    s, j = http("GET", "/api/admin/members", token=device); check("admin members", s == 200 and len(j["members"]) >= 2)
    s, j = http("GET", "/api/admin/og/status", token=device)
    check("og status not connected + mock", s == 200 and j.get("connected") is False and j.get("mockInDev") is True)
    # cleanup recipes
    for r in [rid, rid2]:
        http("DELETE", f"/api/recipes/{r}", token=device)
finally:
    for sql, p in [
        ("DELETE FROM audit WHERE member_id=?", [member_id]),
        ("DELETE FROM shopping_sends WHERE member_id=?", [member_id]),
        ("DELETE FROM api_tokens WHERE member_id=?", [member_id]),
        ("DELETE FROM devices WHERE member_id=?", [member_id]),
        ("DELETE FROM invites WHERE member_id=?", [member_id]),
        ("DELETE FROM members WHERE id=?", [member_id]),
    ]:
        d1(sql, p)
    print("cleanup done")

failed = [r for r in results if not r[1]]
print(f"TOTAL {len(results)} checks, {len(failed)} failed")
sys.exit(1 if failed else 0)
