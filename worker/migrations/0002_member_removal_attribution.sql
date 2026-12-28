-- Member removal must not erase recipe attribution: snapshot the adder's
-- name on the recipe; added_by is nulled when the member is removed.
-- (devices.last_seen_at already exists from 0001; it now backs the family
-- table's last-login column, updated throttled on authenticated requests.)
ALTER TABLE recipes ADD COLUMN added_by_name TEXT;
UPDATE recipes SET added_by_name = (
  SELECT name FROM members WHERE members.id = recipes.added_by
) WHERE added_by IS NOT NULL;
