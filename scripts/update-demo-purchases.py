#!/usr/bin/env python3
"""Classify demo-recipe ingredients for purchase relevance (Eyal 2026-12-28)
and apply migration 0002 to dev D1. Idempotent; dev only.

Per ingredient: (purchaseQty, purchaseUnit, glutenFreeRequired).
purchaseQty=None -> item is listed in the shopping popup with NO portion
(spoon/cup pantry items: salt, spices, oil by spoon...). Only numeric
purchase quantities are ever shown or sent to OurGroceries. The GF flag
marks gluten-relevant purchase items; the badge/ללג note appear only in a
gluten-free context (GF adaptation selected, or inherently GF recipe).
Also rewrites seed-demo.json so fresh seeds carry the same classification.
"""
import json, sys, urllib.request
from pathlib import Path
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ROOT = Path(__file__).resolve().parent.parent
ACCOUNT_ID = "3903e7cd24b94405b411952b3bcaf749"
DB_ID = "35f6331b-e767-41a5-abe5-6bb00bc57029"

# title -> ingredient name -> (purchaseQty, purchaseUnit, glutenFreeRequired)
CLASSIFY = {
 "שניצל": {
  "חזה עוף פרוס לשניצלים": (1, 'ק"ג', False), "ביצים": (2, "יחידות", False),
  "חרדל דיז׳ון": (None, "", False), "קמח לבן": (1, "חבילה", True),
  "פירורי לחם": (1, "חבילה", True), "שומשום": (None, "", False),
  "מלח": (None, "", False), "פלפל שחור גרוס": (None, "", False),
  "פפריקה מתוקה": (None, "", False), "שמן לטיגון": (None, "", False),
  "לימון": (1, "יחידה", False)},
 "מרק עגבניות": {
  "עגבניות מרוסקות בקופסה": (2, "קופסאות", False),
  "עגבניות טריות בשלות": (4, "יחידות", False), "בצל": (1, "יחידה", False),
  "שיני שום": (1, "ראש", False), "גזר": (1, "יחידה", False),
  "שמן זית": (None, "", False), "רסק עגבניות": (1, "קופסה", False),
  "מים או ציר ירקות": (None, "", False), "סוכר": (None, "", False),
  "מלח": (None, "", False), "פלפל שחור גרוס": (None, "", False),
  "עלי בזיליקום טריים": (1, "צרור", False), "שמנת מתוקה": (1, "גביע", False)},
 "בורקס גבינה": {
  "בצק עלים מופשר": (1, "חבילה", True), "גבינה בולגרית מפוררת": (200, "גרם", False),
  "גבינת קוטג׳": (1, "גביע", False), "גבינה צהובה מגוררת": (100, "גרם", False),
  "ביצה": (1, "יחידה", False), "ביצה טרופה": (1, "יחידה", False),
  "קמח": (None, "", True), "שומשום": (None, "", False),
  "פלפל שחור גרוס": (None, "", False)},
 "עוגת שוקולד": {
  "קמח לבן": (1, "חבילה", True), "סוכר": (None, "", False),
  "אבקת קקאו": (1, "חבילה", False), "אבקת אפייה": (None, "", False),
  "סודה לשתייה": (None, "", False), "מלח": (None, "", False),
  "ביצים": (2, "יחידות", False), "חלב": (500, 'מ"ל', False),
  "שמן קנולה": (None, "", False), "תמצית וניל": (None, "", False),
  "מים רותחים": (None, "", False), "שוקולד מריר לציפוי": (150, "גרם", False),
  "שמנת מתוקה לציפוי": (1, "גביע", False)},
 "נודלס ירקות": {
  "אטריות ביצים או אודון": (400, "גרם", True), "גזרים": (2, "יחידות", False),
  "פלפל אדום": (1, "יחידה", False), "כרוב לבן": (1, "יחידה", False),
  "בצל ירוק": (1, "צרור", False), "שיני שום": (1, "ראש", False),
  "ג׳ינג׳ר טרי מגורר": (1, "יחידה", False), "רוטב סויה": (1, "בקבוק", True),
  "רוטב צ׳ילי מתוק": (1, "בקבוק", False), "שמן שומשום": (None, "", False),
  "שמן קנולה": (None, "", False), "שומשום קלוי": (None, "", False)},
 "שקשוקה": {
  "עגבניות בשלות": (6, "יחידות", False), "פלפל אדום": (1, "יחידה", False),
  "בצל": (1, "יחידה", False), "שיני שום": (1, "ראש", False),
  "ביצים": (6, "יחידות", False), "שמן זית": (None, "", False),
  "רסק עגבניות": (1, "קופסה", False), "פפריקה מתוקה": (None, "", False),
  "כמון טחון": (None, "", False), "צ׳ילי גרוס": (None, "", False),
  "מלח": (None, "", False), "פטרוזיליה קצוצה": (1, "צרור", False)},
 "סלט קיסר": {
  "חסה רומית": (2, "ראשים", False), "קרוטונים": (1, "חבילה", True),
  "פרמזן מגורר": (50, "גרם", False), "מיונז": (1, "צנצנת", False),
  "מיץ לימון סחוט": (None, "", False), "חרדל דיז׳ון": (None, "", False),
  "שן שום": (1, "ראש", False), "רוטב וורצ׳סטר": (None, "", False),
  "פתיתי אנשובי": (1, "קופסה", False), "מלח ופלפל שחור": (None, "", False)},
 "ריזוטו פטריות": {
  "אורז ארבוריו לריזוטו": (1, "חבילה", False), "פטריות מעורבות": (400, "גרם", False),
  "בצל קטן": (1, "יחידה", False), "שיני שום": (1, "ראש", False),
  "ציר ירקות חם": (2, "קופסאות", True), "יין לבן יבש": (1, "בקבוק", False),
  "חמאה": (100, "גרם", False), "שמן זית": (None, "", False),
  "פרמזן מגורר": (100, "גרם", False), "טימין טרי": (1, "צרור", False),
  "מלח ופלפל שחור": (None, "", False)},
}

def apply_to_recipe(r):
    table = CLASSIFY.get(r["title"], {})
    missing = []
    for ing in r["ingredients"]:
        if ing["name"] in table:
            qty, unit, gf = table[ing["name"]]
            ing["purchaseQty"], ing["purchaseUnit"], ing["glutenFreeRequired"] = qty, unit, gf
        else:
            missing.append(ing["name"])
    return missing

def d1(sql, params):
    body = json.dumps({"sql": sql, "params": params}).encode()
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/d1/database/{DB_ID}/query",
        data=body, headers={"Content-Type": "application/json"}, method="POST")
    add_surrogate_to_request(req, "custom.cloudflare", entry_name="access_token",
                             allowed_hosts=["api.cloudflare.com"])
    with urllib.request.urlopen(req, timeout=30) as resp:
        return read_json_response(resp)

def rows(result):
    return result["result"][0]["results"]

def main():
    # seed file
    seed_path = ROOT / "seed-demo.json"
    seed = json.loads(seed_path.read_text())
    for r in seed:
        missing = apply_to_recipe(r)
        if missing:
            print(f"WARN seed {r['title']}: unclassified {missing}")
    seed_path.write_text(json.dumps(seed, ensure_ascii=False, indent=1) + "\n")
    print("seed-demo.json classified")

    # migration 0002 (idempotent)
    cols = [c["name"] for c in rows(d1("PRAGMA table_info(recipes)", []))]
    if "added_by_name" not in cols:
        d1("ALTER TABLE recipes ADD COLUMN added_by_name TEXT", [])
        print("migration 0002: column added")
    d1("UPDATE recipes SET added_by_name=(SELECT name FROM members WHERE members.id=recipes.added_by) "
       "WHERE added_by IS NOT NULL AND added_by_name IS NULL", [])
    print("migration 0002: attribution backfilled")

    # live demo recipes: merge classification into existing data JSON
    live = rows(d1("SELECT id,title,data FROM recipes WHERE demo=1", []))
    for row in live:
        data = json.loads(row["data"])
        missing = apply_to_recipe(data)
        if missing:
            print(f"WARN live {row['title']}: unclassified {missing}")
        d1("UPDATE recipes SET data=? WHERE id=?",
           [json.dumps(data, ensure_ascii=False), row["id"]])
        print(f"live demo classified: {row['title']}")

if __name__ == "__main__":
    main()
