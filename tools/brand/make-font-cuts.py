#!/usr/bin/env python
"""Turn the brand's variable fonts into plain font files, one per setting we use.

Canva, Keynote, Google Slides and Word only offer a variable font's default, and Fraunces'
default is its heaviest cut for small text. Each file gets its own family name, so it shows
up in the font menu.

Run:  python tools/brand/make-font-cuts.py [--out DIR]     (needs fonttools and brotli)

The files go to brand-fonts/, which git ignores. Both typefaces are under the SIL Open Font
License.
"""

import argparse
import os
import sys

try:
    from fontTools import ttLib
    from fontTools.varLib import instancer
except ImportError:  # pragma: no cover - a dependency message, not logic
    sys.exit("fontTools is required:  pip install fonttools brotli")

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(REPO, "frontend", "src", "fonts")

# Named for the job, because that is what a font menu shows. Optical size 144 is drawn for large
# text; at 24 the thin strokes survive small sizes.
CUTS = [
    ("Fraunces-var.woff2", {"opsz": 144, "wght": 600},
     "Flock Fraunces Display", "SemiBold", "slide titles, section headings"),
    ("Fraunces-var.woff2", {"opsz": 144, "wght": 800},
     "Flock Fraunces Display", "Bold", "a title that needs punch, the one hero number"),
    ("Fraunces-var.woff2", {"opsz": 24, "wght": 900},
     "Flock Fraunces Wordmark", "Black", "the logo wordmark, and only that"),
    ("HankenGrotesk-var.woff2", {"wght": 400},
     "Flock Hanken Grotesk", "Regular", "body copy, bullets, sources, table cells"),
    ("HankenGrotesk-var.woff2", {"wght": 500},
     "Flock Hanken Grotesk", "Medium", "labels, small headings, captions"),
    ("HankenGrotesk-var.woff2", {"wght": 700},
     "Flock Hanken Grotesk", "Bold", "emphasis inside body copy"),
]


def rename(font, family, style):
    """Give the file its own family name, or every cut shows up as "Fraunces". IDs 1/2 are for
    older apps, 16/17 for newer ones.
    """
    name = font["name"]
    full = f"{family} {style}"
    postscript = f"{family.replace(' ', '')}-{style.replace(' ', '')}"
    for nid, value in ((1, family), (2, style), (4, full), (6, postscript),
                       (16, family), (17, style)):
        for record in list(name.names):
            if record.nameID == nid:
                name.setName(value, nid, record.platformID, record.platEncID, record.langID)
        name.setName(value, nid, 3, 1, 0x409)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(REPO, "brand-fonts"))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    for src, axes, family, style, purpose in CUTS:
        path = os.path.join(SRC, src)
        if not os.path.exists(path):
            sys.exit(f"missing source font: {path}")
        font = ttLib.TTFont(path)
        available = {a.axisTag for a in font["fvar"].axes}
        # The web files carry only some axes, and asking for a missing one fails.
        pinned = {k: v for k, v in axes.items() if k in available}
        dropped = set(axes) - set(pinned)
        font = instancer.instantiateVariableFont(font, pinned, inplace=False,
                                                 updateFontNames=False)
        rename(font, family, style)
        out_name = f"{family.replace(' ', '-')}-{style}.ttf"
        font.flavor = None  # write a plain TTF; woff2 is for browsers, not font menus
        font.save(os.path.join(args.out, out_name))
        note = f"  (axes not in this build, skipped: {sorted(dropped)})" if dropped else ""
        print(f"{out_name:44} {purpose}{note}")

    print(f"\n{len(CUTS)} files in {args.out}")
    print("Upload these to Canva: Brand > Brand Kit > Fonts > Upload a font.")


if __name__ == "__main__":
    main()
