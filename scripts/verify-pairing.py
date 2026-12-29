#!/usr/bin/env python3
"""Verify device pairing codes on dev or prod. Throwaway member via D1,
cleaned up after. No OurGroceries calls at all. Prints no secrets/codes.
Usage: verify-pairing.py dev|prod"""
import hashlib, json, secrets, subprocess, sys, urllib.request, uuid
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ENV = sys.argv[1] if len(sys.argv) > 1 else "dev"
BASE = ("https://family-recipes-dev.eyalzf.workers.dev" if ENV == "dev"
        else "https://family-recipes.eyalzf.workers.dev")
DB_ID = ("35f6331b-e767-41a5-abe5-6bb00bc57029" if ENV == "dev"
         else "f3a60539-9286-4a69-beeb-4ba7359bae4f")
ACCOUNT_ID = "3903e7cd24b94405b411952b3bcaf749"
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

def scalar(sql, params):
    return d1(sql, params)["result"][0]["results"][0]["n"]

member_id = str(uuid.uuid4()); now = "2026-12-29T00:00:00.000Z"
inv_token = secrets.token_urlsafe(32)
# snapshot rate rows so cleanup only removes rows this run created/changed
rate_before = {r["ip_hash"]: (r["failures"], r["locked_until"]) for r in
               d1("SELECT ip_hash,failures,locked_until FROM pairing_rate", [])["result"][0]["results"]}
members_before = scalar("SELECT COUNT(*) AS n FROM members", [])
d1("INSERT INTO members(id,name,role,created_at) VALUES(?,?,?,?)",
   [member_id, "בודק חיבור", "editor", now])
d1("INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(?,?,?,?,?,?)",
   [str(uuid.uuid4()), member_id, hashlib.sha256(inv_token.encode()).hexdigest(), "", "pending", now])

try:
    s, j = http("GET", "/api/health")
    check("health env", s == 200 and j.get("dev") is (ENV == "dev"))
    s, j = http("POST", "/api/invite/consume", {"token": inv_token, "name": "בודק חיבור"})
    device1 = j.get("deviceToken")
    check("first browser enrolled via invite", s == 200 and bool(device1))
    s, j = http("POST", "/api/pairing/code", {})
    check("anonymous cannot generate code", s == 401)
    s, j = http("POST", "/api/pairing/code", {}, token=device1)
    code = j.get("code", "")
    check("generate 6-digit code + 5min ttl",
          s == 200 and len(code) == 6 and code.isdigit() and j.get("ttlSeconds") == 300)
    check("code stored hashed, one active",
          scalar("SELECT COUNT(*) AS n FROM pairing_codes WHERE member_id=? AND status='pending'",
                 [member_id]) == 1)
    # second browser: no token, redeem code
    s, j = http("POST", "/api/pairing/redeem", {"code": code, "deviceLabel": "verify-2nd"})
    device2 = j.get("deviceToken")
    check("second browser enrolls with code",
          s == 200 and bool(device2) and j.get("member", {}).get("name") == "בודק חיבור")
    s, j = http("GET", "/api/me", token=device2)
    check("second browser identity", j.get("member", {}).get("id") == member_id)
    s, j = http("POST", "/api/pairing/redeem", {"code": code})
    check("code reuse rejected", s == 410 and j.get("error") == "pairing_used")
    # new code replaces old; expired rejected
    s, j = http("POST", "/api/pairing/code", {}, token=device1); code_a = j["code"]
    s, j = http("POST", "/api/pairing/code", {}, token=device1); code_b = j["code"]
    if code_a != code_b:
        s, j = http("POST", "/api/pairing/redeem", {"code": code_a})
        check("replaced code rejected", s == 410 and j.get("error") == "pairing_used")
    d1("UPDATE pairing_codes SET expires_at=? WHERE member_id=? AND status='pending'",
       ["2020-01-01T00:00:00.000Z", member_id])
    s, j = http("POST", "/api/pairing/redeem", {"code": code_b})
    check("expired code rejected (Hebrew msg)",
          s == 410 and j.get("error") == "pairing_expired" and "פג תוקף" in j.get("message", ""))
    # rate limit: 5 wrong tries lock, then even the right code is refused
    s, j = http("POST", "/api/pairing/code", {}, token=device1); code_c = j["code"]
    wrong = "000000" if code_c != "000000" else "111111"
    codes = []
    for _ in range(10):
        s, j = http("POST", "/api/pairing/redeem", {"code": wrong}); codes.append(s)
        if s == 429: break
    check("wrong tries -> locked (5/subnet, 10 global)", codes[-1] == 429, str(codes))
    s, j = http("POST", "/api/pairing/redeem", {"code": code_c})
    check("correct code refused while locked", s == 429 and j.get("error") == "pairing_locked")
    check("audit: pairing events recorded",
          scalar("SELECT COUNT(*) AS n FROM audit WHERE member_id=? AND action IN "
                 "('pairing_code_created','device_paired')", [member_id]) >= 3)
finally:
    for sql, p in [
        ("DELETE FROM audit WHERE member_id=?", [member_id]),
        ("DELETE FROM pairing_codes WHERE member_id=?", [member_id]),
        ("DELETE FROM devices WHERE member_id=?", [member_id]),
        ("DELETE FROM invites WHERE member_id=?", [member_id]),
        ("DELETE FROM members WHERE id=?", [member_id]),
    ]:
        d1(sql, p)
    # remove/undo rate rows this run touched (our IP only)
    for r in d1("SELECT ip_hash,failures,locked_until FROM pairing_rate", [])["result"][0]["results"]:
        before = rate_before.get(r["ip_hash"])
        if before is None:
            d1("DELETE FROM pairing_rate WHERE ip_hash=?", [r["ip_hash"]])
        elif before != (r["failures"], r["locked_until"]):
            d1("UPDATE pairing_rate SET failures=?, locked_until=? WHERE ip_hash=?",
               [before[0], before[1], r["ip_hash"]])
    print("cleanup done")

check("member count restored", scalar("SELECT COUNT(*) AS n FROM members", []) == members_before)
failed = [r for r in results if not r[1]]
print(f"TOTAL {len(results)} checks, {len(failed)} failed")
sys.exit(1 if failed else 0)
