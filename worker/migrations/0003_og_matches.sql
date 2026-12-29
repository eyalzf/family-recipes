-- Locked OurGroceries matches (Eyal 2026-12-29): when an ingredient does
-- not exactly match an existing OurGroceries item, the user locks the match
-- in a dialog (existing item, or new item with an existing category).
-- Keyed by normalized ingredient name + gluten-free variant, so future
-- sends of the same ingredient are certain and skip the dialog.
CREATE TABLE og_matches (
  key TEXT PRIMARY KEY,
  ingredient_name TEXT NOT NULL,
  gf INTEGER NOT NULL DEFAULT 0,
  og_name TEXT NOT NULL,
  category TEXT,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
