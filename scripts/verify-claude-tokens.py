#!/usr/bin/env python3
"""Live verification of Muse token self-service (editor + admin).

Creates throwaway editor + admin members directly in D1, exercises
/api/me/api-tokens over HTTP, then cleans up. Prints no secrets.
Usage: verify-claude-tokens.py [dev|prod]
"""
import hashlib, json, secrets, subprocess, sys, urllib.request, uuid
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ENV = sys.argv[1] if len(sys.argv) > 1 else "dev"
BASE = ("https://family-recipes-dev.eyalzf.workers.dev" if ENV == "dev"
        else "https://family-recipes.eyalzf.workers.dev")
ACCOUNT_ID = "3903e7cd24b94405b411952b3bcaf749"
DB_ID = ("35f6331b-e767-41a5-abe5-6bb00bc57029" if ENV == "dev"
         else "f3a60539-9286-4a69-beeb-4ba7359bae4f")
results = []
def check(name, cond, extra=""):
    results.append((name, bool(cond)))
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
    add_surrogate_to_request(req, "custom.cloudflare", entry_name="access_token",
                             allowed_hosts=["api.cloudflare.com"])
    with urllib.request.urlopen(req, timeout=30) as r:
        return read_json_response(r)

NOW = "2026-12-29T00:00:00.000Z"
def make_member(name, role):
    mid = str(uuid.uuid4()); inv = secrets.token_urlsafe(32)
    d1("INSERT INTO members(id,name,role,created_at) VALUES(?,?,?,?)", [mid, name, role, NOW])
    d1("INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(?,?,?,?,?,?)",
       [str(uuid.uuid4()), mid, hashlib.sha256(inv.encode()).hexdigest(), "", "pending", NOW])
    s, j = http("POST", "/api/invite/consume", {"token": inv, "name": name, "deviceLabel": "verify-tokens"})
    assert s == 200 and j.get("deviceToken"), (s, j)
    return mid, j["deviceToken"]

editor_id = admin_id = None
try:
    s, j = http("GET", "/api/health")
    check(f"health {ENV}", s == 200 and j.get("dev") is (ENV == "dev"))
    # anonymous cannot touch token endpoints
    for method, path in [("GET", "/api/me/api-tokens"), ("POST", "/api/me/api-tokens"),
                         ("DELETE", "/api/me/api-tokens/whatever")]:
        s, j = http(method, path, {} if method == "POST" else None)
        check(f"anonymous {method} tokens blocked", s == 401)

    editor_id, ed_device = make_member("עורך טוקן בדיקה", "editor")
    admin_id, ad_device = make_member("מנהל טוקן בדיקה", "admin")

    # editor self-service: list empty, generate, list, act as editor
    s, j = http("GET", "/api/me/api-tokens", token=ed_device)
    check("editor lists own tokens (empty)", s == 200 and j.get("tokens") == [])
    s, j = http("POST", "/api/me/api-tokens", {"label": "Muse"}, token=ed_device)
    check("editor generates token", s == 201 and j.get("token", "").startswith("fr_"))
    ed_token, ed_token_id = j["token"], j["id"]
    s, j = http("GET", "/api/me", token=ed_token)
    check("token acts as editor", j.get("member", {}).get("id") == editor_id
          and j.get("member", {}).get("role") == "editor" and j.get("via") == "api")
    s, j = http("GET", "/api/me/api-tokens", token=ed_device)
    rows = j.get("tokens", [])
    check("editor list shows token w/ created+lastUsed",
          len(rows) == 1 and rows[0]["id"] == ed_token_id
          and bool(rows[0].get("createdAt")) and bool(rows[0].get("lastUsedAt")))
    check("list never returns token value", "token" not in rows[0] and "token_hash" not in rows[0])

    # a Muse token itself cannot manage tokens
    s, j = http("POST", "/api/me/api-tokens", {"label": "x"}, token=ed_token)
    check("api token cannot mint tokens", s == 401)
    s, j = http("GET", "/api/me/api-tokens", token=ed_token)
    check("api token cannot list tokens", s == 401)

    # editor cannot manage others': admin creates own token first
    s, j = http("POST", "/api/me/api-tokens", {"label": "Muse"}, token=ad_device)
    check("admin generates own token (self-service)", s == 201 and j.get("token"))
    ad_token, ad_token_id = j["token"], j["id"]
    s, j = http("GET", "/api/me", token=ad_token)
    check("admin token acts as admin", j.get("member", {}).get("role") == "admin")
    s, j = http("DELETE", f"/api/me/api-tokens/{ad_token_id}", token=ed_device)
    check("editor cannot revoke other's token", s == 404)
    s, j = http("GET", "/api/me", token=ad_token)
    check("other's token still works after editor attempt", j.get("member", {}).get("id") == admin_id)
    s, j = http("POST", f"/api/admin/members/{editor_id}/api-token", {"label": "x"}, token=ed_device)
    check("editor cannot use admin token endpoint", s == 403)
    s, j = http("DELETE", f"/api/admin/api-tokens/{ad_token_id}", token=ed_device)
    check("editor cannot use admin revoke endpoint", s == 403)

    # admin can still manage others' tokens
    s, j = http("POST", f"/api/admin/members/{editor_id}/api-token", {"label": "Muse"}, token=ad_device)
    check("admin creates token for editor", s == 201 and j.get("token"))
    admin_made_token, admin_made_id = j["token"], j["id"]
    s, j = http("GET", "/api/me", token=admin_made_token)
    check("admin-made token acts as editor", j.get("member", {}).get("id") == editor_id)
    s, j = http("GET", "/api/admin/members", token=ad_device)
    ed_row = next((m for m in j.get("members", []) if m["id"] == editor_id), {})
    check("family table lists editor tokens", len(ed_row.get("apiTokens", [])) == 2)
    s, j = http("DELETE", f"/api/admin/api-tokens/{admin_made_id}", token=ad_device)
    check("admin revokes editor token", s == 200)
    s, j = http("GET", "/api/me", token=admin_made_token)
    check("admin-revoked token rejected", j.get("member") is None)

    # editor revokes own; reuse rejected
    s, j = http("DELETE", f"/api/me/api-tokens/{ed_token_id}", token=ed_device)
    check("editor revokes own token", s == 200)
    s, j = http("GET", "/api/me", token=ed_token)
    check("revoked own token rejected", j.get("member") is None)
    s, j = http("DELETE", f"/api/me/api-tokens/{ed_token_id}", token=ed_device)
    check("double revoke 404", s == 404)
    s, j = http("GET", "/api/me/api-tokens", token=ed_device)
    check("editor list empty after revoke", j.get("tokens") == [])

    # admin revokes own via self-service too
    s, j = http("DELETE", f"/api/me/api-tokens/{ad_token_id}", token=ad_device)
    check("admin revokes own token (self-service)", s == 200)
finally:
    for mid in [editor_id, admin_id]:
        if not mid: continue
        for sql in ["DELETE FROM audit WHERE member_id=?",
                    "DELETE FROM api_tokens WHERE member_id=?",
                    "DELETE FROM pairing_codes WHERE member_id=?",
                    "DELETE FROM devices WHERE member_id=?",
                    "DELETE FROM invites WHERE member_id=?",
                    "DELETE FROM members WHERE id=?"]:
            d1(sql, [mid])
    print("cleanup done")

failed = [r for r in results if not r[1]]
print(f"TOTAL {len(results)} checks, {len(failed)} failed ({ENV})")
sys.exit(1 if failed else 0)
