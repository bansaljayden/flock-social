"""Rebuild the website's copies of the Flux model and pictures.

Reads flock-sensor/enclosure/preview/ and writes frontend/public/sensor/. That folder is not
called flux/, because a static server would then answer /flux with it instead of the page.

The model loses its unused parts and attributes, each named part becomes one mesh, and
positions are stored in fewer bits. Meshopt and Draco would be smaller, but they need
WebAssembly, which the site's security policy forbids. The file is gzipped here and unpacked
by the page, because Cloudflare Pages does not compress .glb. The pictures are written as
WebP and AVIF, at one and two times their width on the page.

Run:  python frontend/scripts/flux_assets.py     (needs Pillow 11+ and Node)
"""
from pathlib import Path
import gzip
import json
import shutil
import struct
import subprocess
import sys
import tempfile

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "flock-sensor" / "enclosure" / "preview"
OUT = ROOT / "frontend" / "public" / "sensor"
GLTF_TRANSFORM = "@gltf-transform/cli@4.1.1"

# Only for the wall-mounted pictures.
WALL_ONLY = {"CAMVATE wall arm (24007)", "Arm screw and stem", "Wall (for scale)"}

# name -> width on the page in CSS pixels; a picture twice as wide is written too. The step
# pictures stand in where the 3D view does not run.
RENDERS = {
    "flux-assembled": 700,
    "flux-exploded": 1100,
    "flux-inside": 520,
    "flux-back": 520,
    "flux-arm": 520,
    "flux-below": 520,
    **{f"flux-step{i}": 700 for i in range(2, 8)},
}


def npx(*args):
    cmd = ["npx", "-y", GLTF_TRANSFORM, *args]
    subprocess.run(cmd, check=True, shell=sys.platform == "win32")


def strip_meshes(src, dst, names):
    """A copy of a GLB in which the named nodes hold no meshes; prune then drops what nothing
    uses.
    """
    data = src.read_bytes()
    json_len = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + json_len])
    rest = data[20 + json_len:]
    nodes = gltf["nodes"]
    todo = [i for i, n in enumerate(nodes) if n.get("name") in names]
    while todo:
        node = nodes[todo.pop()]
        node.pop("mesh", None)
        todo.extend(node.get("children", []))
    body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    body += b" " * (-len(body) % 4)
    head = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body) + len(rest))
    dst.write_bytes(head + struct.pack("<I4s", len(body), b"JSON") + body + rest)


def model():
    src = SRC / "flux-assembly.glb"
    out = OUT / "flux-assembly.glb.gz"
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        strip_meshes(src, t / "a.glb", WALL_ONLY)
        npx("prune", str(t / "a.glb"), str(t / "b.glb"), "--keep-attributes", "false")
        npx("weld", str(t / "b.glb"), str(t / "c.glb"))
        npx("join", str(t / "c.glb"), str(t / "d.glb"), "--keep-meshes", "true", "--keep-named", "true")
        npx("quantize", str(t / "d.glb"), str(t / "e.glb"))
        glb = (t / "e.glb").read_bytes()
    out.write_bytes(gzip.compress(glb, compresslevel=9, mtime=0))
    old = OUT / "flux-assembly.glb"
    if old.exists():
        old.unlink()
    print(f"model: {src.stat().st_size // 1024} KB -> {len(glb) // 1024} KB, "
          f"{out.stat().st_size // 1024} KB gzipped")


def save_pair(im, name, width):
    for scale in (1, 2):
        w = min(width * scale, im.width)
        h = round(im.height * w / im.width)
        sized = im.resize((w, h), Image.LANCZOS)
        suffix = "" if scale == 1 else "@2x"
        sized.save(OUT / f"{name}{suffix}.webp", quality=82, method=6)
        sized.save(OUT / f"{name}{suffix}.avif", quality=60)


def hero():
    """The picture at the top of /flux: the box and its shadow, cut to 4:3. Found from the
    pixels, so a new render crops itself.
    """
    im = Image.open(SRC / "flux-assembled.png").convert("RGB")
    ground = im.getpixel((2, 2))
    mask = Image.new("L", im.size)
    px, mp = im.load(), mask.load()
    for y in range(0, im.height, 2):
        for x in range(0, im.width, 2):
            # The stand and the soft shadow are only a little darker than the ground.
            if max(abs(a - b) for a, b in zip(px[x, y], ground)) > 3:
                mp[x, y] = 255
    x0, y0, x1, y1 = mask.getbbox()
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    w = max(x1 - x0, (y1 - y0) * 4 / 3) * 1.3
    w = min(w, im.width, im.height * 4 / 3)
    h = w * 3 / 4
    left = min(max(0, cx - w / 2), im.width - w)
    top = min(max(0, cy - h / 2), im.height - h)
    crop = im.crop((round(left), round(top), round(left + w), round(top + h)))
    save_pair(crop, "flux-hero", 560)
    print(f"hero: {crop.width}x{crop.height} from the assembled render")


def renders():
    for name, width in RENDERS.items():
        save_pair(Image.open(SRC / f"{name}.png").convert("RGB"), name, width)
    print(f"renders: {len(RENDERS)} images, WebP and AVIF at 1x and 2x")


# The pictures of the Tables section, whose sources are outside the repo:
#
#   python frontend/scripts/flux_assets.py --tables-only --tables-src <dir>
#
# A retake gets a new name, because Cloudflare keeps serving the old file under the old one.
TABLES = {
    "flux-tables-illustration": 640,
    "flux-tables-room": 640,
    "tables-tab-desktop-v2": 1080,
    "tables-tab-phone-v2": 260,
}
TABLES_FILES = {
    "flux-tables-illustration": "flux-tables-illustration.png",
    "flux-tables-room": "flux-sees-tables-room.png",
    "tables-tab-desktop-v2": "tables-tab-desktop.png",
    "tables-tab-phone-v2": "tables-tab-phone.png",
}


def tables(src):
    for name, width in TABLES.items():
        save_pair(Image.open(src / TABLES_FILES[name]).convert("RGB"), name, width)
    print(f"tables: {len(TABLES)} images, WebP and AVIF at 1x and 2x")


if __name__ == "__main__":
    # --src <dir> reads the export from another folder; --images-only skips the model.
    if "--src" in sys.argv:
        SRC = Path(sys.argv[sys.argv.index("--src") + 1])
    OUT.mkdir(parents=True, exist_ok=True)
    if "--tables-src" in sys.argv:
        tables(Path(sys.argv[sys.argv.index("--tables-src") + 1]))
    if "--tables-only" in sys.argv:
        sys.exit(0)
    if "--images-only" not in sys.argv:
        model()
    renders()
    hero()
