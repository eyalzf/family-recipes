#!/usr/bin/env python3
"""Generate full-bleed square app icons from the chosen cloche source.

The source artwork sits in a rounded rectangle with black wedges outside
the corners. Eyal requires no visible edges (iOS applies its own rounding):
the exterior black is flood-filled with the artwork's sampled dark-brown
background so every icon is an opaque full square, corner to corner.
Maskable variants keep the artwork in the central 80% safe zone on the
same background color. Run: python3 scripts/make-icons.py
"""
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "icon-cloche-source.webp"
PUBLIC = ROOT / "public"

src = Image.open(SRC).convert("RGB")
arr = np.asarray(src).astype(np.int16)
# Sample the artwork background near the top edge centre.
bg = tuple(int(v) for v in np.median(arr[0:40, 700:900].reshape(-1, 3), axis=0))
print("sampled background:", bg, "#%02X%02X%02X" % bg)

# Exterior = near-black components touching the border (the corner wedges).
near_black = arr.max(axis=2) <= 10
labels, _ = ndimage.label(near_black)
border_labels = set(np.unique(np.concatenate(
    [labels[0, :], labels[-1, :], labels[:, 0], labels[:, -1]]))) - {0}
exterior = np.isin(labels, list(border_labels))
# Swallow the anti-aliased rounded edge: dilate a few px, but only replace
# pixels at least as dark as the background (never artwork highlights).
dilated = ndimage.binary_dilation(exterior, iterations=4)
dark_enough = arr.max(axis=2) <= max(bg) + 2
fill = dilated & dark_enough
out = np.asarray(src).copy()
out[fill] = bg
full = Image.fromarray(out)
full.save(ROOT / "assets" / "icon-cloche-fullbleed.png", optimize=True)
print(f"filled {int(fill.sum())} exterior pixels")

for name, size in [("favicon-32.png", 32), ("apple-touch-icon.png", 180),
                   ("icon-192.png", 192), ("icon-512.png", 512)]:
    full.resize((size, size), Image.LANCZOS).save(PUBLIC / name, optimize=True)
    print(name, size)
full.resize((48, 48), Image.LANCZOS).save(
    PUBLIC / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
print("favicon.ico 16/32/48")
for name, size in [("icon-maskable-192.png", 192), ("icon-maskable-512.png", 512)]:
    canvas = Image.new("RGB", (size, size), bg)
    inner = int(size * 0.8)
    canvas.paste(full.resize((inner, inner), Image.LANCZOS),
                 ((size - inner) // 2, (size - inner) // 2))
    canvas.save(PUBLIC / name, optimize=True)
    print(name, size, "inner", inner)

# Programmatic corner check: opaque, corners match background.
for name in ["apple-touch-icon.png", "icon-192.png", "icon-512.png",
             "icon-maskable-192.png", "icon-maskable-512.png", "favicon-32.png"]:
    im = Image.open(PUBLIC / name)
    assert im.mode == "RGB", (name, im.mode)  # no alpha channel
    w, h = im.size
    corners = [im.getpixel(p) for p in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]]
    dist = [max(abs(int(a) - int(b)) for a, b in zip(c, bg)) for c in corners]
    print(name, im.size, "corners", corners, "max channel diff vs bg", max(dist))
    assert max(dist) <= 3, (name, corners, bg)
print("corner check OK")
