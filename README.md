# ספר המתכונים המשפחתי (Family Recipes)

Shared family recipe book, Hebrew RTL. Cloudflare Workers + D1 + R2,
React + Vite + Hono, same pattern as Show Recommender. Free tiers only,
`workers.dev` PWA, no custom domain, no Workers AI.

- **Dev:** https://family-recipes-dev.eyalzf.workers.dev (mock OurGroceries send until connected)
- **Production:** not deployed yet; promotion only after Eyal reviews dev.

## Access model

- Anonymous: browse, search, filter, view recipes, scale servings, switch
  adaptations and freeze mode. No registration.
- Registration is per-device only, via single-use invite links. First open
  enrolls the device and consumes the link; a second open lands in the
  anonymous view. Admin generates a new link per additional device; a pending
  unused link is shown on the member detail and can be resent.
- Roles: `editor` and `admin` only (no view role). Edits, adding recipes and
  sending ingredients to OurGroceries require a registered device.
- Name: admin presets it, member confirms/edits on first login, later the
  member (profile) or admin can change it. Attribution is by member identity.
- Every edit is audited; each recipe shows its change history, and the admin
  family view shows recent activity.

## Design

Design B, warm modern cards (selected by Eyal 2026-12-28): rounded photo
cards, colorful category chips, sticky search, bottom navigation on phones,
rotating/crossfading home hero background, dish-themed recipe header with
gradient overlay and a floating info card. Color theme כהה ענברי (dark
amber, chosen by Eyal 2026-12-28 from four offered themes; picker removed):
dark brown-charcoal `#171310`, amber `#C96511` + antique gold, off-white
text, Dribbble-inspired style only. Themes remain CSS variables in
`src/style.css`. The design only restyles existing capabilities; it adds no
features (no recipe of the week, no favorites, no cook mode, no ratings,
no meal planning).

Recipe page: back control to the list (deep links `#/recipe/<id>` work and
back returns to the list), aligned info row, one minimal variations row
(servings + adaptations only), ingredients and instructions side by side
(stacked on phones, ingredients first), shopping button
(להוסיף לעגלת הקניות) under the ingredients with errors/success shown
directly below it, and freezing as a collapsible section below the recipe
(freeze/serve switch and guidelines inside; freeze supplies join the
shopping sheet when freeze mode is selected).

## Recipes

Explicit servings with unit; the servings control scales ingredient
quantities and shows scaling guidance. Adaptations highlight changed
ingredients and why; only explicitly labeled gluten-free products count as
safe. Freeze-planned recipes are marked and switch between freeze mode
(how to freeze, serve from frozen, storage duration, freeze supplies in the
shopping sheet) and immediate serving. No favorites.

## OurGroceries

Per-recipe shopping sheet with editable ingredients/quantities. Sends go
directly from the Worker to the household OurGroceries account, list
`Shopping List` (`JAQg0zvmkisJF1bsRf1XT8`) only. Hebrew item names; portion
and `ללג` go in the item note only, never the name. Sends are deduped
against active list items and logged. The admin connects once in the family
view (OAuth with dynamic client registration + PKCE against
`https://www.ourgroceries.com/oauth2`); the refresh token is stored
AES-GCM-encrypted in D1 with the `APP_SECRET` Worker secret. The MCP
integration is experimental, so on failure the app shows the list to copy
and prompts to reconnect. In dev, `OG_MOCK=1` simulates sends until the
account is connected.

## Muse API

Scoped per-member API tokens (admin generates/revokes in the family view;
shown once, stored hashed). Maxi uses Eyal's token, Lucy uses Daniel's;
each writes as that member. Base URL is the app origin. Header:
`Authorization: Bearer fr_...`

- `GET /api/recipes?q=&category=&glutenFree=1&vegetarian=1&hasFreeze=1&maxTime=&addedBy=`
- `GET /api/recipes/:id` (includes change history)
- `POST /api/recipes` — create. A visual is mandatory (see Images below):
  pass `imageBase64` + `imageContentType` + `imageAttribution`, or
  `generatedVisual: true` for the generated fallback card; otherwise the
  API returns `400 image_required`. Body fields: `title, category, description,
  prepMinutes, servings, servingsUnit, glutenFree, vegetarian,
  ingredients[{name,quantity,unit,note,glutenFreeRequired}], steps[],
  scalingGuidance, adaptations[{name,description,changes[{ingredient,
  replacement,reason}]}], freeze{mode: planned|available|none, howToFreeze,
  serveFromFrozen, storageDuration, supplies[], noneReason}, sourceUrl`.
  When uploading from chat, Muse extracts the recipe, asks about freeze
  mode, and fills these fields.
- `PUT /api/recipes/:id` — update (audited, field-level summary).
- `DELETE /api/recipes/:id` — creator or admin.
- `GET /api/me` — who the token acts as.

Never put real tokens in code, chat, or logs. Connector setup for each
person's Muse happens separately with their own token.

## Images and storage caps

Every recipe MUST have a visual; nothing ships imageless. Enforcement:
`POST /api/recipes` requires `imageBase64` (photo) or an explicit
`generatedVisual: true` (server-generated warm gradient card with the dish
title, stored in R2 as SVG), and an edit cannot leave a recipe imageless.
The manual add/edit form requires a photo or the generated-visual checkbox.

Muse upload pipeline, in order:
1. Source photo from the link/photo the user gave Muse, uploaded through
   the API (`imageBase64`, compressed to ~1200px JPEG, <=400 KB).
2. Otherwise a curated free photo (Pixabay preferred for R2 self-hosting,
   Pexels manual download; Unsplash API hotlinking conflicts with R2),
   uploaded with `imageAttribution {source, photographer, pageUrl, license}`,
   which the recipe page displays as a credit line.
3. Otherwise a Muse-generated dish image uploaded the same way, or as a
   last resort `generatedVisual: true`.

Demo recipes were backfilled with curated Pexels photos (attribution stored
per recipe) by `scripts/backfill-demo-images.py` (idempotent, dev only).

Photos are compressed in the browser (~1200px JPEG) before upload to R2.
Hard caps keep usage inside the R2 free tier (overage bills, so caps are
mandatory): max 400 KB per image, max 4 images per recipe, max 8 GB total,
with a storage indicator in the admin view.

## Backups

Admin JSON export button in the family view. D1 Time Travel provides
point-in-time restore for the last 7 days on the free plan.

## Develop / deploy (dev)

```sh
npm run build        # vite build + bundle worker (embeds dist assets)
npm run typecheck
npm test
# deploy dev (API deploy; the Cloudflare token cannot go to wrangler):
python3 ~/workspace/show-recommender-tools/deploy_worker.py \
  family-recipes-dev worker/bundle.js deploy/bindings-dev.json
# verify live flows (throwaway member, cleaned up after):
PYTHONPATH=/opt/muse/skills/custom-connector-setup/bin python3 scripts/verify-dev.py
```

Resources (dev): Worker `family-recipes-dev`, D1 `family-recipes-dev`,
R2 bucket `family-recipes-dev`, secret `APP_SECRET` (set via
`scripts/set-secret.py`, value never committed). Migrations in
`worker/migrations/`, applied via the D1 API. Demo seed recipes are marked
`demo` and deletable in the app.
