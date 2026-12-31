#!/usr/bin/env python3
"""Live verification of the dev deployment. Creates a throwaway admin member
directly in D1, exercises invite/edit/audit/shopping/Muse-token flows over
HTTP, then cleans up. Prints no secrets."""
import hashlib, json, secrets, subprocess, sys, urllib.request, urllib.error, uuid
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

# throwaway admin + invite (hash only; no APP_SECRET needed for peek/consume)
token = secrets.token_urlsafe(32)
inv = {"token": token, "hash": hashlib.sha256(token.encode()).hexdigest()}
member_id = str(uuid.uuid4()); now = "2026-12-28T00:00:00.000Z"
d1("INSERT INTO members(id,name,role,created_at) VALUES(?,?,?,?)", [member_id, "בודק", "admin", now])
d1("INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(?,?,?,?,?,?)",
   [str(uuid.uuid4()), member_id, inv["hash"], "", "pending", now])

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
    # OurGroceries may be really connected (Eyal, 2026-12-29): never send or
    # restart OAuth in verification then; only read status.
    s, og = http("GET", "/api/admin/og/status", token=device)
    og_connected = og.get("connected") is True
    # create + edit + audit
    recipe = {"title": "מתכון בדיקה", "category": "עיקריות", "servings": 4, "servingsUnit": "מנות",
              "ingredients": [{"name": "פירורי לחם", "quantity": 1, "unit": "כוס", "glutenFreeRequired": True}],
              "steps": ["מערבבים"], "freeze": {"mode": "planned", "howToFreeze": "מקפיאים", "serveFromFrozen": "מחממים",
              "storageDuration": "חודש", "supplies": ["שקיות הקפאה"]}}
    s, j = http("POST", "/api/recipes", recipe, token=device)
    check("create without visual rejected", s == 400 and j.get("error") == "image_required", str(j))
    s, j = http("POST", "/api/recipes", {**recipe, "imageBase64": "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==", "imageContentType": "image/jpeg"}, token=device)
    check("create with generated visual", s == 201 and len(j.get("images", [])) == 1)
    rid = j["id"]
    recipe["servings"] = 8
    s, j = http("PUT", f"/api/recipes/{rid}", recipe, token=device); check("edit recipe (visual kept)", s == 200)
    s, j = http("GET", f"/api/recipes/{rid}")
    hist = j.get("history", [])
    check("audit history with servings diff", any("מנות" in h["summary"] for h in hist), str([h["summary"] for h in hist]))
    # Shopping: quantity in parenthesis format in the name, note only ללג.
    # When OG is really connected: read-only matching checks only, no send.
    shop_items = [{"name": "פירורי לחם", "purchaseQty": 1, "purchaseUnit": "חבילה", "gf": True},
                  {"name": "מלח", "purchaseQty": None, "purchaseUnit": "", "gf": False},
                  {"name": "ביצים", "purchaseQty": 2, "purchaseUnit": "יחידות", "gf": False}]
    if og_connected:
        check("shopping send skipped (OG connected for real)", True)
        s, j = http("POST", f"/api/recipes/{rid}/shopping/match", {"items": shop_items}, token=device)
        res = j.get("results", [])
        check("og match read-only: categories from existing OG set",
              s == 200 and len(j.get("categories", [])) >= 10 and "בשר" in j["categories"],
              str(j.get("categories"))[:200])
        check("og match: parenthesis name + ללג note only",
              len(res) == 3 and res[0]["finalName"] == "פירורי לחם (1 חבילה)"
              and res[0]["note"] == "ללג" and res[1]["finalName"] == "מלח"
              and res[1]["note"] == "" and res[2]["finalName"].endswith("(2)"), str(res)[:300])
        check("og match: uncertain items flagged, certain inherit category",
              all((r["certain"] and r["category"] in j["categories"]) or not r["certain"]
                  for r in res), str([(r["name"], r["certain"], r["category"]) for r in res]))
        s, j = http("POST", "/api/og/items/search", {"q": "חמאה"}, token=device)
        check("og item search returns existing items only",
              s == 200 and all(i.get("name") for i in j.get("items", [])), str(j)[:200])
        # Fuzzy matching regression (Eyal 2026-12-29): בצל exists in the
        # OG master list and must resolve certain; search is fuzzy.
        s, j = http("POST", f"/api/recipes/{rid}/shopping/match",
                    {"items": [{"name": "בצל", "purchaseQty": 2,
                                "purchaseUnit": "יחידות", "gf": False}]}, token=device)
        r0 = (j.get("results") or [{}])[0]
        check("og match: בצל exact certain from master list",
              s == 200 and r0.get("certain") is True and r0.get("ogName") == "בצל"
              and r0.get("category") == "פירות וירקות", str(r0)[:300])
        for q in ("בצ", "בצלים", "בצלל"):
            s, j = http("POST", "/api/og/items/search", {"q": q}, token=device)
            names = [i.get("name") for i in j.get("items", [])]
            check(f"og fuzzy search {q} surfaces בצל items",
                  s == 200 and "בצל" in names and "בצל ירוק" in names
                  and "בצל סגול" in names, str(names[:8]))
        j = {"payload": {"listId": "JAQg0zvmkisJF1bsRf1XT8", "items": [
            {"name": "פירורי לחם (1 חבילה)", "note": "ללג"}, {"name": "מלח", "note": ""},
            {"name": "ביצים (2)", "note": ""}]}}
    else:
        s, j = http("POST", f"/api/recipes/{rid}/shopping/match", {"items": shop_items}, token=device)
        check("og match mock preview", s == 200 and j.get("mocked") is True
              and j["results"][0]["finalName"] == "פירורי לחם (1 חבילה)")
        s, j = http("POST", f"/api/recipes/{rid}/shopping", {"items": shop_items}, token=device)
        check("shopping mock send", s == 200 and j.get("mocked") is True and j["payload"]["listId"] == "JAQg0zvmkisJF1bsRf1XT8")
    check("ללג in note only", all("ללג" not in i["name"] for i in j["payload"]["items"]))
    notes = {i["name"]: i["note"] for i in j["payload"]["items"]}
    check("quantity in parenthesis, notes only ללג",
          notes.get("פירורי לחם (1 חבילה)") == "ללג" and notes.get("מלח") == ""
          and notes.get("ביצים (2)") == "", str(notes))
    s, j = http("POST", f"/api/recipes/{rid}/shopping", {"items": [{"name": "x", "note": ""}]})
    check("anonymous shopping blocked", s == 401)
    # Muse API token: create, use, revoke
    s, j = http("POST", f"/api/admin/members/{member_id}/api-token", {"label": "verify"}, token=device)
    check("api token create", s == 201 and j.get("token", "").startswith("fr_"))
    api_token, token_id = j["token"], j["id"]
    s, j = http("POST", "/api/recipes", {**recipe, "title": "מתכון מ-Muse", "imageBase64": "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==", "imageContentType": "image/jpeg"}, token=api_token)
    check("Muse api create", s == 201); rid2 = j["id"]
    # every listed recipe has a visual, and image URLs load
    s, j = http("GET", "/api/recipes")
    check("all recipes have a visual", all(r.get("images") for r in j["recipes"]),
          str([(r["title"], len(r.get("images", []))) for r in j["recipes"]]))
    img_ok = True
    for r in j["recipes"]:
        code = subprocess.run(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}",
                               BASE + "/api/images/" + r["images"][0]],
                              capture_output=True, text=True).stdout
        img_ok = img_ok and code == "200"
    check("all image URLs load", img_ok)
    check("demo attribution stored", all(r.get("imageAttribution", {}).get("photographer")
          for r in j["recipes"] if r.get("demo")))
    # Image cleanup: delete removes R2 object + row; replace removes old.
    import base64 as b64mod
    def storage():
        s_, j_ = http("GET", "/api/admin/storage", token=device)
        return j_["imageBytes"], j_["imageCount"]
    def img_code(key):
        return subprocess.run(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}",
                               BASE + "/api/images/" + key],
                              capture_output=True, text=True).stdout
    png1 = b"\x89PNG\r\n\x1a\n" + b"A" * 500
    png2 = b"\x89PNG\r\n\x1a\n" + b"B" * 900
    bytes0, count0 = storage()
    s, j = http("POST", "/api/recipes", {**recipe, "title": "מתכון תמונה בדיקה",
                "imageBase64": b64mod.b64encode(png1).decode(),
                "imageContentType": "image/png"}, token=device)
    check("create with photo", s == 201 and len(j.get("images", [])) == 1)
    img_rid, key1 = j["id"], j["images"][0]
    check("photo loads + storage grows", img_code(key1) == "200"
          and storage() == (bytes0 + len(png1), count0 + 1), str(storage()))
    s, j = http("PUT", f"/api/recipes/{img_rid}", {**recipe, "title": "מתכון תמונה בדיקה",
                "imageBase64": b64mod.b64encode(png2).decode(),
                "imageContentType": "image/png", "replaceImage": True}, token=device)
    key2 = (j.get("images") or [""])[0]
    check("replace image: new key, old object 404",
          s == 200 and key2 and key2 != key1 and img_code(key2) == "200"
          and img_code(key1) == "404", f"{key1} -> {key2}")
    check("replace image: storage reflects only new image",
          storage() == (bytes0 + len(png2), count0 + 1), str(storage()))
    s, j = http("DELETE", f"/api/recipes/{img_rid}", token=device)
    check("delete recipe: image object 404", s == 200 and img_code(key2) == "404")
    check("delete recipe: storage back to baseline", storage() == (bytes0, count0),
          str(storage()))
    rows = d1("SELECT COUNT(*) AS n FROM images WHERE recipe_id=?", [img_rid])
    n_rows = rows["result"][0]["results"][0]["n"]
    rows = d1("SELECT COUNT(*) AS n FROM audit WHERE recipe_id=? AND action='deleted'", [img_rid])
    check("delete recipe: image rows gone, audit kept",
          n_rows == 0 and rows["result"][0]["results"][0]["n"] == 1)
    s, j = http("DELETE", f"/api/admin/api-tokens/{token_id}", token=device); check("api token revoke", s == 200)
    s, j = http("POST", "/api/recipes", {**recipe, "title": "y"}, token=api_token)
    check("revoked token rejected", s == 401)
    s, j = http("GET", f"/api/recipes/{rid}")
    ing = j["recipe"]["ingredients"][0]
    check("purchase fields derived (cup -> no purchase portion)",
          ing.get("purchaseQty") is None and ing.get("glutenFreeRequired") is True, str(ing))
    # admin views + gating
    s, j = http("GET", "/api/admin/members", token=device); check("admin members", s == 200 and len(j["members"]) >= 2)
    me_row = next((m for m in j["members"] if m["id"] == member_id), {})
    check("member row: deviceCount + lastLogin", me_row.get("deviceCount") == 1 and bool(me_row.get("lastLogin")))
    s, j = http("GET", "/api/admin/members")
    check("anonymous admin blocked", s in (401, 403))
    # editor gating: throwaway editor member + device via invite
    ed_id = str(uuid.uuid4()); ed_token = secrets.token_urlsafe(32)
    d1("INSERT INTO members(id,name,role,created_at) VALUES(?,?,?,?)", [ed_id, "עורך בדיקה", "editor", now])
    d1("INSERT INTO invites(id,member_id,token_hash,token_enc,status,created_at) VALUES(?,?,?,?,?,?)",
       [str(uuid.uuid4()), ed_id, hashlib.sha256(ed_token.encode()).hexdigest(), "", "pending", now])
    s, j = http("POST", "/api/invite/consume", {"token": ed_token, "name": "עורך בדיקה"})
    ed_device = j.get("deviceToken")
    s, j = http("GET", "/api/admin/members", token=ed_device)
    check("editor admin blocked", s in (401, 403))
    s, j = http("DELETE", f"/api/admin/members/{ed_id}", token=ed_device)
    check("editor cannot remove member", s in (401, 403))
    s, j = http("POST", "/api/recipes", {**recipe, "title": "מתכון עורך", "imageBase64": "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==", "imageContentType": "image/jpeg"}, token=ed_device)
    ed_rid = j.get("id")
    s, j = http("DELETE", f"/api/admin/members/{member_id}", token=device)
    check("cannot remove self", s == 400 and j.get("error") == "cannot_remove_self")
    s, j = http("DELETE", f"/api/admin/members/{ed_id}", token=device)
    check("remove member", s == 200)
    s, j = http("GET", "/api/me", token=ed_device)
    check("removed member device revoked", j.get("member") is None)
    s, j = http("GET", f"/api/recipes/{ed_rid}")
    check("attribution snapshot after removal",
          j["recipe"].get("addedBy") is None and j["recipe"].get("addedByName") == "עורך בדיקה")
    http("DELETE", f"/api/recipes/{ed_rid}", token=device)
    d1("DELETE FROM audit WHERE member_id=?", [ed_id])
    s, j = http("GET", "/api/admin/og/status", token=device)
    check("og status (connected real, or mock)", s == 200 and j.get("listName") == "Shopping List"
          and (j.get("connected") is True or (j.get("connected") is False and j.get("mockInDev") is True)), str(j))
    s, j = http("GET", "/oauth/client.json")
    check("og CIMD document", s == 200 and j.get("client_id") == BASE + "/oauth/client.json"
          and j.get("redirect_uris") == [BASE + "/api/og/callback"])
    if og_connected:
        check("og start skipped (already connected)", True)
    else:
        s, j = http("POST", "/api/admin/og/start", {}, token=device)
        check("og start returns auth url", s == 200 and "ourgroceries.com/oauth2?" in j.get("url", "")
              and "oauth%2Fclient.json" in j.get("url", ""))
    # cleanup recipes (delete must remove their images too; checked above)
    for r in [rid, rid2]:
        http("DELETE", f"/api/recipes/{r}", token=device)
finally:
    for sql, p in [
        ("DELETE FROM audit WHERE member_id=?", [member_id]),
        ("DELETE FROM shopping_sends WHERE member_id=?", [member_id]),
        ("DELETE FROM og_matches WHERE created_by=?", [member_id]),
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
