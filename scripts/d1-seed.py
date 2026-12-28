#!/usr/bin/env python3
"""Apply /tmp/fr-seed.json to the dev D1 via parameterized queries.
Dev only: clears members/invites/devices/recipes/audit first."""
import json, sys, urllib.request, urllib.error, uuid
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ACCOUNT_ID = "3903e7cd24b94405b411952b3bcaf749"
DB_ID = "35f6331b-e767-41a5-abe5-6bb00bc57029"

def call(sql, params):
    body = json.dumps({"sql": sql, "params": params}).encode()
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/d1/database/{DB_ID}/query",
        data=body, headers={"Content-Type": "application/json"}, method="POST")
    add_surrogate_to_request(req, "custom.cloudflare", entry_name="access_token", allowed_hosts=["api.cloudflare.com"])
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = read_json_response(resp)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"HTTP {exc.code}: {exc.read().decode('utf-8','replace')[:300]}")
    if not data.get("success"):
        raise RuntimeError(json.dumps(data)[:300])

seed = json.load(open("/tmp/fr-seed.json", encoding="utf-8"))
for table in ["audit", "shopping_sends", "images", "recipes", "api_tokens", "devices", "invites", "members"]:
    call(f"DELETE FROM {table}", [])
now, admin = seed["now"], seed["adminId"]
call("INSERT INTO members(id,name,role,created_at) VALUES(?,?,?,?)", [admin, "אייל", "admin", now])
call("INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(?,?,?,?,?,?)",
     [str(uuid.uuid4()), admin, seed["inviteHash"], seed["inviteEnc"], "pending", now])
for r in seed["recipes"]:
    data = {**r, "images": [], "sourceUrl": ""}
    call("""INSERT INTO recipes(id,title,category,gluten_free,vegetarian,prep_minutes,has_freeze,added_by,demo,data,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
         [str(uuid.uuid4()), r["title"], r["category"], 1 if r["glutenFree"] else 0,
          1 if r["vegetarian"] else 0, r.get("prepMinutes"), 1 if r["freeze"]["mode"] != "none" else 0,
          admin, 1, json.dumps(data, ensure_ascii=False), now, now])
print(f"seeded admin + {len(seed['recipes'])} demo recipes")
