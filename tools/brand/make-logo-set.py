#!/usr/bin/env python
"""Redraw every Flock mark that carries the word.

The word is set in Fraunces at optical size 24, the cut for small text: at 144 the thin
strokes vanish in a small mark. Each file is drawn at its own size and never scaled down from
a larger one. The three birds come from the original artwork. The app icon has no lettering,
so it is not made here.

Run:  python tools/brand/make-logo-set.py [--dry-run] [--out DIR]     (needs Pillow and
fontTools)
"""

import argparse
import io
import os
import sys

from PIL import Image, ImageDraw, ImageFont

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PUBLIC = os.path.join(REPO, "frontend", "public")
FONT_SRC = os.path.join(REPO, "frontend", "src", "fonts", "Fraunces-var.woff2")

# The colours of the original artwork.
CREAM = (243, 236, 220)
NAVY = (0, 40, 72)

# Where the birds and the word sit in the 512px original; everything else is scaled from it.
BIRDS_BOX = (106, 88, 382, 281)     # left, top, right, bottom
WORDMARK_TOP = 296                  # top of the cap height

# Small marks set the word wider and tighter, so each stroke is more than a pixel wide. The 64px
# one stays narrower because the site clips it to a circle, which would cut the F and the K.
LETTERING = {
    "large": {"min_dia": 128, "width": 0.74, "tracking": 26},
    "mid":   {"min_dia": 56,  "width": 0.76, "tracking": 8},
    "small": {"min_dia": 0,   "width": 0.88, "tracking": 6},
}

# A white square with a cream disc that touches its edges. Whoever shows it can clip it to a
# circle.
TARGETS = [
    ("flock-logo.png", 512),
    ("logo512.png", 512),
    ("logo192.png", 192),
    ("apple-touch-icon.png", 180),
    (os.path.join("marks", "logo-64.png"), 64),
]
FAVICON = ("favicon.ico", [48, 32, 16])


def load_font(size):
    """Fraunces, in the cut for small sizes."""
    from fontTools import ttLib
    from fontTools.varLib import instancer
    font = ttLib.TTFont(FONT_SRC)
    axes = {a.axisTag for a in font["fvar"].axes}
    pinned = {k: v for k, v in {"opsz": 24, "wght": 900}.items() if k in axes}
    font = instancer.instantiateVariableFont(font, pinned, inplace=False,
                                             updateFontNames=False)
    buf = io.BytesIO()
    font.flavor = None
    font.save(buf)
    buf.seek(0)
    return ImageFont.truetype(buf, size)


def tracked_width(draw, text, font, tracking):
    return sum(draw.textlength(c, font=font) for c in text) + tracking * (len(text) - 1)


def draw_tracked(draw, xy, text, font, fill, tracking):
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=font, fill=fill)
        x += draw.textlength(ch, font=font) + tracking


def build(dia, source_birds):
    """One mark, drawn at its final size."""
    k = dia / 512.0
    img = Image.new("RGBA", (dia, dia), (255, 255, 255, 255))
    ImageDraw.Draw(img).ellipse((0, 0, dia - 1, dia - 1), fill=CREAM + (255,))

    bl, bt, br, bb = BIRDS_BOX
    birds = source_birds.resize((max(1, int((br - bl) * k)), max(1, int((bb - bt) * k))),
                                Image.LANCZOS)
    # The birds come with a cream background; remove it so the disc shows through.
    px = birds.load()
    for y in range(birds.height):
        for x in range(birds.width):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, 0) if (r + g + b) > 480 else (r, g, b, a)
    img.paste(birds, (int(bl * k), int(bt * k)), birds)

    draw = ImageDraw.Draw(img)
    word = "FLOCK"
    rule = next(r for r in (LETTERING["large"], LETTERING["mid"], LETTERING["small"])
                if dia >= r["min_dia"])
    tracking = max(1, int(rule["tracking"] * k))
    target = dia * rule["width"]
    # Set the spacing first, then find the size that fits the width, so the word never runs past
    # the disc.
    size = max(6, int(120 * k))
    for _ in range(24):
        font = load_font(size)
        width = tracked_width(draw, word, font, tracking)
        if abs(width - target) <= 1.5:
            break
        size = max(6, int(size * target / width))
    font = load_font(size)
    width = tracked_width(draw, word, font, tracking)
    draw_tracked(draw, ((dia - width) / 2, int(WORDMARK_TOP * k)), word, font, NAVY, tracking)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=PUBLIC)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    master = os.path.join(PUBLIC, "flock-logo.png")
    if not os.path.exists(master):
        sys.exit(f"missing the source artwork: {master}")
    source_birds = Image.open(master).convert("RGBA").crop(BIRDS_BOX)

    for name, dia in TARGETS:
        path = os.path.join(args.out, name)
        print(f"{name:34} {dia}x{dia}" + ("  (dry run)" if args.dry_run else ""))
        if not args.dry_run:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            build(dia, source_birds).save(path)

    name, sizes = FAVICON
    path = os.path.join(args.out, name)
    print(f"{name:34} {', '.join(str(s) for s in sizes)}" + ("  (dry run)" if args.dry_run else ""))
    if not args.dry_run:
        # Each icon size is drawn on its own, then all go into one file.
        frames = [build(s, source_birds) for s in sizes]
        frames[0].save(path, format="ICO",
                       sizes=[(s, s) for s in sizes],
                       append_images=frames[1:])

    print("\nUntouched on purpose: appstore-icon-1024.png and the iOS AppIcon."
          "\nThey carry the birds alone, with no lettering.")


if __name__ == "__main__":
    main()
