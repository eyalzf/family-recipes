# ספר המתכונים המשפחתי (Family Recipes)

Shared family recipe book, Hebrew RTL. Cloudflare Workers + D1 + R2,
React + Vite + Hono, same pattern as Show Recommender. Free tiers only,
`workers.dev` PWA, no custom domain, no Workers AI.

- **Dev:** https://family-recipes-dev.eyalzf.workers.dev (demo recipes;
  OurGroceries connected for real sends since 2026-12-29)
- **Production:** https://family-recipes.eyalzf.workers.dev (promoted
  2026-12-29 after Eyal's review; fresh D1/R2, admin אייל only, no demo
  recipes; OurGroceries connects separately in prod)

## Access model

- Anonymous: browse, search, filter, view recipes, scale servings, switch
  adaptations and freeze mode. No registration.
- Registration is per-device only, via single-use invite links. First open
  enrolls the device and consumes the link; a second open lands in the
  anonymous view. Admin generates a new link per additional device; a pending
  unused link is shown on the member detail and can be resent.
- Additional browsers/PWAs (each has separate storage): a registered member
  generates a device pairing code in their profile or the family page
  ("חיבור דפדפן נוסף"): 6 digits, 5 minutes, single-use, one active per
  member, stored hashed, countdown shown. The anonymous view has a visible
  "הזנת קוד" button in the header/nav; entering the code enrolls that
  browser as the member who generated it. Wrong guesses lock redeem after
  5 failures per subnet (10 globally) for 10 minutes. Pairing is audited.
- Roles: `editor` and `admin` only (no view role). Edits, adding recipes and
  sending ingredients to OurGroceries require a registered device.
- Name: admin presets it, member confirms/edits on first login, later the
  member (profile) or admin can change it. Attribution is by member identity.
- Every edit is audited; each recipe shows its change history, and the admin
  family view shows recent activity.
- The family page is admin-only (nav, view, and every `/api/admin/*`
  endpoint; anonymous/editor get 403). Members are a table: name, role
  (editable), last login (most recent device `last_seen_at`, updated
  throttled to once per 5 minutes per device; "טרם התחבר" if none), device
  count, and actions: generate code (fresh single-use invite link in a
  popup with copy; pending link viewable in the row details) and remove
  member (confirm dialog; cannot remove self or the last admin; devices,
  invites and Muse tokens are revoked, recipes keep attribution via an
  `added_by_name` snapshot). "Add member" is a button opening a popup
  (name + role) that creates the member and shows its invite link.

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

Sharing (dev first, Eyal 2026-12-31): a שיתוף button at the top of the
recipe screen, next to the back button, visible to anonymous and
registered viewers alike. It shares a link via the device share sheet
(`navigator.share` with title/text/url); where that is unavailable it
copies the text + link to the clipboard and confirms below the button.
Shared text is a short clamped description (it starts with the recipe
name, so no separate title line), a meta line (servings · prep time ·
ללא גלוטן / צמחוני when relevant), and the link on its own last line.
The URL is the `/recipe/<id>` path route: the Worker serves the SPA
shell with per-recipe Open Graph tags (`og:title`, `og:description`,
`og:image` = the recipe photo, Twitter card), so chat link previews
show the dish image, and the SPA loads the recipe from the path,
anonymously. Legacy `#/recipe/<id>` hash links keep working. The link
is built from the origin only, so an invite query string never leaks
into a shared link.

## OurGroceries

Per-recipe shopping sheet with editable ingredients. Purchase relevance
(Eyal 2026-12-28): the popup shows only numeric purchase quantities
(2 יחידות / 500 גרם / 1 חבילה), scaled with servings and rounded up to
buyable amounts (whole packs/units, 50g steps, half-kilo steps). Cooking
measures (spoon/cup) are not buyable: an ingredient with no relevant
purchase portion (salt by the teaspoon, spices, oil by spoon) is listed
with no portion at all, and no portion reaches the OurGroceries note.
Each ingredient carries `purchaseQty` (number, or `null` = no purchase
portion), `purchaseUnit`, and `glutenFreeRequired` (gluten-relevant when
buying). When absent, purchase fields derive from quantity/unit (grams
>=50, ml >=100, and countable units carry over; spoon/cup derive to
null). The gluten-free badge (🚫🌾 ללא גלוטן) appears only next to
gluten-relevant items and only in a gluten-free context (the ללא גלוטן
adaptation selected, or an inherently gluten-free recipe); other items
are unmarked, and in the original version nothing is marked. Matching (Eyal 2026-12-29): each ingredient is matched against existing
OurGroceries items (Shopping List + master/history). An exact normalized
name match, or a previously locked match, is certain and inherits the
item's name and category. Anything else opens a matching dialog before
sending: pick an existing OG item (searchable, existing items only) or
confirm a new item in a category chosen only from existing OG categories
(`get_categories`; the app never creates a category). Locks persist in the
`og_matches` table keyed by normalized ingredient name + gluten-free
variant. The quantity goes in the item name in OG parenthesis format
(`ביצים (2)`, `חזה עוף (1 ק"ג)`, `פירורי לחם (1 חבילה)`; no purchase
portion, no parenthesis), and the note is only `ללג` or empty. The sheet
previews the final OG name and category per item. Sends go directly from
the Worker to the household OurGroceries account, list `Shopping List`
(`JAQg0zvmkisJF1bsRf1XT8`) only, are deduped against identical active
items, and are logged; if OurGroceries is unreachable nothing is sent. The admin connects once in the family
view (OAuth + PKCE against `https://www.ourgroceries.com/oauth2`; dynamic
client registration there only accepts allowlisted client names such as
Muse/Claude with fixed redirect URIs, so the app instead hosts a Client ID
Metadata Document at `/oauth/client.json` and uses that URL as `client_id`,
which OurGroceries supports); the refresh token is stored
AES-GCM-encrypted in D1 with the `APP_SECRET` Worker secret. The MCP
integration is experimental, so on failure the app reports the error and sends nothing. In dev, `OG_MOCK=1` simulates sends until the
account is connected.

## Muse API

Scoped per-member API tokens, self-service for every editor/admin: the
"טוקן ל-Muse" panel lives in the member's profile ("פרופיל" in
the nav; also on the admin family page), where a member generates (shown once, copy
button, warning), lists (created/last used) and revokes their own
tokens via `GET/POST /api/me/api-tokens` and
`DELETE /api/me/api-tokens/:id` (device session only; a Muse token
cannot manage tokens; anonymous gets 401; max 10 active). Admins can
additionally create/revoke other members' tokens from the family table
("טוקן ל-Muse" button per row). Tokens are stored hashed. Maxi uses
Eyal's token, Lucy uses Daniel's; each writes as that member. Base URL
is the app origin. Header:
`Authorization: Bearer fr_...`

- `GET /api/recipes?q=&category=&glutenFree=1&vegetarian=1&hasFreeze=1&maxTime=&addedBy=`
- `GET /api/recipes/:id` (includes change history)
- `POST /api/recipes` — create. A visual is mandatory (see Images below):
  pass `imageBase64` (JPEG/PNG/WebP) + `imageContentType` +
  `imageAttribution`; otherwise the API returns `400 image_required`.
  A generated gradient card does not count as an image. Body fields: `title, category, description,
  prepMinutes, servings, servingsUnit, glutenFree, vegetarian,
  ingredients[{name,quantity,unit,note,glutenFreeRequired,
  purchaseQty,purchaseUnit}] (purchaseQty: numeric buyable amount, or
  null for spoon/cup pantry items with no purchase portion; set
  glutenFreeRequired on flour/breadcrumbs/dough/noodles/soy-sauce-type
  items that must be labeled gluten-free in the GF version), steps[],
  scalingGuidance, adaptations[{name,description,changes[{ingredient,
  replacement,reason}]}], freeze{mode: planned|available|none, howToFreeze,
  serveFromFrozen, storageDuration, supplies[], noneReason}, sourceUrl`.
  When uploading from chat, Muse extracts the recipe, asks about freeze
  mode, and fills these fields.
- `PUT /api/recipes/:id` — update (audited, field-level summary).
  `imageBase64` appends a photo; with `replaceImage: true` it replaces the
  primary image and the old image's R2 object + row are deleted. Image keys
  dropped from `images[]` are likewise deleted.
- `DELETE /api/recipes/:id` — creator or admin. Deletes the recipe's images
  (R2 objects + accounting rows, including orphans under its prefix); audit
  history is kept, including the deletion entry.
- `GET /api/me` — who the token acts as.

Never put real tokens in code, chat, or logs. Connector setup for each
person's Muse happens separately with their own token.

## Images and storage caps

Every recipe MUST have a real dish photo; nothing ships imageless and a
generated gradient card does not count (Eyal, 2026-12-31, after two
Lucy-uploaded recipes used the old fallback). Enforcement:
`POST /api/recipes` requires `imageBase64` (JPEG/PNG/WebP), an edit cannot
leave a recipe imageless, and the manual add form requires a photo.

Muse upload pipeline, in order:
1. Source photo from the link/photo the user gave Muse, uploaded through
   the API (`imageBase64`, compressed to ~1200px JPEG, <=400 KB).
2. Otherwise a curated free photo (Pixabay preferred for R2 self-hosting,
   Pexels manual download; Unsplash API hotlinking conflicts with R2),
   uploaded with `imageAttribution {source, photographer, pageUrl, license}`,
   which the recipe page displays as a credit line.
3. Otherwise a Muse-generated dish image uploaded the same way. There is
   no imageless or gradient-card fallback.

Demo recipes were backfilled with curated Pexels photos (attribution stored
per recipe) by `scripts/backfill-demo-images.py` (idempotent, dev only).

Photos are compressed in the browser (~1200px JPEG) before upload to R2.
Hard caps keep usage inside the R2 free tier (overage bills, so caps are
mandatory): max 400 KB per image, max 4 images per recipe, max 8 GB total,
with a storage indicator in the admin view.

## App icon

Cookbook-cloche icon chosen by Eyal 2026-12-28; source in
`assets/icon-cloche-source.webp`. Icons are opaque full-bleed squares with
no visible edges: the source's black corner wedges are flood-filled with
its sampled dark-brown background `#251C1A` (`scripts/make-icons.py`,
master in `assets/icon-cloche-fullbleed.png`), so iOS rounding shows no
wedges or frame. Generated in `public/`: `favicon.ico` (16/32/48),
`favicon-32.png`, `apple-touch-icon.png` (180), manifest icons
`icon-192.png` / `icon-512.png` (any) and `icon-maskable-192.png` /
`icon-maskable-512.png` (artwork in the central 80% safe zone on the same
full-bleed background).

## App updates / refreshing

The app shell (`/`, `/index.html`), `/sw.js` and the manifest are served
`no-store`, hashed `/assets/*` are immutable, and the service worker is
stamped with a build version at bundle time, so every deploy is detected
promptly: navigations are network-first, the app checks for a new SW on
open/refocus/every 5 minutes, and when one is waiting it shows
"גרסה חדשה זמינה" with a רענון button (nothing reloads mid-use without
the tap). Manual refresh: browser — pull-to-refresh or reload; iOS PWA —
close the app fully (swipe it away in the app switcher) and reopen, or
tap רענון on the update banner when it appears.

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

## Deploy (prod)

Same build, prod bindings (`IS_DEV_WORKER=false`, no `OG_MOCK`):

```sh
npm run build
python3 ~/workspace/show-recommender-tools/deploy_worker.py \
  family-recipes worker/bundle.js deploy/bindings-prod.json
```

Resources (prod): Worker `family-recipes`, D1 `family-recipes`
(`f3a60539-9286-4a69-beeb-4ba7359bae4f`), R2 bucket `family-recipes`,
secret `APP_SECRET` (separate from dev, never committed). Dev and prod
share no data, members, invites, tokens, or OurGroceries connection.
