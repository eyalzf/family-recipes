#!/usr/bin/env python3
"""Backfill curated free photos (Pexels, manual download) for demo recipes
that have no visual yet. Uploads to the dev R2 bucket under the app caps
(<=400 KB/image) and stores attribution metadata on the recipe.
Idempotent: recipes that already have an image are skipped. Dev only."""
import json, sys, urllib.request, urllib.error, uuid
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ACCOUNT_ID = "3903e7cd24b94405b411952b3bcaf749"
DB_ID = "35f6331b-e767-41a5-abe5-6bb00bc57029"
BUCKET = "family-recipes-dev"
MAX_IMAGE_BYTES = 400 * 1024

# title -> (pexels photo id, photographer, photo page)
PHOTOS = {
    "שניצל": (19396433, "Nadin Sh",
              "https://www.pexels.com/photo/schnitzel-with-baked-potatoes-and-arugula-salad-19396433/"),
    "מרק עגבניות": (539451, "Foodie Factor",
              "https://www.pexels.com/photo/brown-soup-in-white-ceramic-bowl-539451/"),
    "בורקס גבינה": (18663961, "Jacob Yavin",
              "https://www.pexels.com/photo/khachapuri-18663961/"),
    "עוגת שוקולד": (6341572, "Marta Dzedyshko",
              "https://www.pexels.com/photo/chocolate-cake-on-wooden-stand-near-ceramic-dishes-6341572/"),
    "נודלס ירקות": (2347311, "Engin Akyurt",
              "https://www.pexels.com/photo/stir-fry-noodles-in-bowl-2347311/"),
    "שקשוקה": (6275111, "Nataliya Vaitkevich",
              "https://www.pexels.com/photo/eggs-and-tomatoes-on-red-surface-6275111/"),
    "סלט קיסר": (12557608, "Alejandro Aznar",
              "https://www.pexels.com/photo/caesar-salad-served-in-white-bowl-12557608/"),
    "ריזוטו פטריות": (31779539, "Adriano Bragi",
              "https://www.pexels.com/photo/delicious-mushroom-risotto-with-parmesan-cheese-31779539/"),
}

def cf(method, path, body=None, content_type="application/json"):
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}{path}",
        data=body, headers={"Content-Type": content_type}, method=method)
    add_surrogate_to_request(req, "custom.cloudflare", entry_name="access_token",
                             allowed_hosts=["api.cloudflare.com"])
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return read_json_response(resp)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:300]}")

def d1(sql, params):
    out = cf("POST", f"/d1/database/{DB_ID}/query",
             json.dumps({"sql": sql, "params": params}).encode())
    if not out.get("success"):
        raise RuntimeError(json.dumps(out)[:300])
    return out["result"][0]["results"]

rows = d1("SELECT id, title, data FROM recipes WHERE demo=1", [])
done = skipped = 0
for row in rows:
    data = json.loads(row["data"])
    if data.get("images"):
        skipped += 1
        continue
    photo = PHOTOS.get(row["title"])
    if not photo:
        print(f"no curated photo for {row['title']}, skipping")
        continue
    pid, photographer, page = photo
    url = f"https://images.pexels.com/photos/{pid}/pexels-photo-{pid}.jpeg?auto=compress&cs=tinysrgb&w=1200"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        img = resp.read()
    if len(img) > MAX_IMAGE_BYTES:
        raise RuntimeError(f"{row['title']}: {len(img)} bytes exceeds cap")
    if not img.startswith(b"\xff\xd8"):
        raise RuntimeError(f"{row['title']}: not a JPEG")
    key = f"{row['id']}/{uuid.uuid4()}.jpg"
    cf("PUT", f"/r2/buckets/{BUCKET}/objects/{key}", img, "image/jpeg")
    d1("INSERT INTO images(key,recipe_id,size_bytes,created_at) VALUES(?,?,?,?)",
       [key, row["id"], len(img), "2026-12-28T00:00:00.000Z"])
    data["images"] = [key]
    data["imageAttribution"] = {"source": "Pexels", "photographer": photographer,
                                "pageUrl": page, "license": "Pexels License (free to use)"}
    d1("UPDATE recipes SET data=? WHERE id=?",
       [json.dumps(data, ensure_ascii=False), row["id"]])
    done += 1
    print(f"{row['title']}: {len(img)} bytes, photo by {photographer} (Pexels {pid})")
print(f"backfilled {done}, skipped {skipped} already-imaged")
