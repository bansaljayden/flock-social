#!/usr/bin/env python3
"""Export every part of the enclosure from flux_cad.py.

    python export.py                # needs build123d (see README, Exporting)
    python export.py --no-preview   # skip the pictures

Writes 3mf/ (the print plates), stl/ (each printed part on its own), step/
(the solid model: the whole box as an assembly, and each made part), paper/
(the paper check) and preview/ (the pictures in the README), after running
every check in flux_cad.py. The files it writes are committed, so nobody
needs build123d to build the box.

This module imports build123d only inside main(), so the tests can read its
lists and helpers without it.
"""

import argparse
import datetime
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

# (part name in flux_cad.printed_parts, output name). Every printed part.
PRINTED = [
    ('body', 'flux-1-body'),
    ('back', 'flux-2-back'),
    ('stand', 'flux-3-stand'),
    ('sensor_pill', 'flux-4-sensor_pill'),
    ('screen_clamp', 'flux-5-screen_clamp'),
    ('logo_inlay', 'flux-6-logo_inlay'),
]

# Print plates: each a .3mf any slicer opens with its parts already the right
# way up and laid out, named, in the order to print them. (file, colour, parts)
# The small plate goes first: it is the quick one, and it proves the printer.
PLATES = [
    ('Flux-print-1-small-parts', 'cream', ['stand', 'sensor_pill'] + ['screen_clamp'] * 4),
    ('Flux-print-2-back', 'navy', ['back']),
    ('Flux-print-3-body', 'navy', ['body']),
    ('Flux-print-4-wordmark-optional', 'cream', ['logo_inlay']),
]

# How finely a part's curves are cut into triangles, in radians. The back is
# mostly small round holes, so it is cut a little coarser: at 0.1 it alone is
# 25 MB, and a 2.6 mm hole has far more sides than a printer can show.
FACET_ANGLE = {'back': 0.35}

# A fixed timestamp, so an unchanged model writes an unchanged STEP file.
STEP_STAMP = datetime.datetime(2026, 12, 19, 0, 0, 0)

FACET = re.compile(
    r'facet normal\s+(\S+)\s+(\S+)\s+(\S+)\s+outer loop\s+'
    r'vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+'
    r'vertex\s+(\S+)\s+(\S+)\s+(\S+)\s+endloop\s+endfacet')


def canonical_stl(path):
    """Rewrite an ASCII STL with its triangles in one fixed order.

    A mesher can write the same solid with its triangles in a different order
    on different runs, and then a real change cannot be told from a reshuffle.
    Each triangle is rotated to start at its smallest corner, which keeps its
    winding and so which way it faces, and the triangles are then sorted.
    Coordinates are rounded to a micrometre. Same solid, same bytes.
    """
    facets = []
    for f in FACET.findall(path.read_text()):
        normal = tuple(f'{float(v):.6f}' for v in f[0:3])
        corners = [tuple(f'{float(v):.4f}' for v in f[i:i + 3]) for i in (3, 6, 9)]
        key = [tuple(float(c) for c in v) for v in corners]
        start = key.index(min(key))
        corners = corners[start:] + corners[:start]
        key = key[start:] + key[:start]
        facets.append((key, normal, corners))
    facets.sort(key=lambda item: item[0])
    lines = ['solid flux']
    for _, normal, corners in facets:
        lines.append(f'  facet normal {" ".join(normal)}')
        lines.append('    outer loop')
        lines.extend(f'      vertex {" ".join(v)}' for v in corners)
        lines.append('    endloop')
        lines.append('  endfacet')
    lines.append('endsolid flux')
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')
    return len(facets)


def fmt(v):
    s = f'{v:.3f}'.rstrip('0').rstrip('.')
    return '0' if s in ('-0', '') else s


def wire_path(wire, step=0.05):
    """One closed wire as SVG path data: straight edges exactly, curves as fine
    segments. y is flipped, since an SVG's y runs down the page."""
    pts = []
    for edge in wire.order_edges():
        if edge.geom_type.name == 'LINE':
            seg = [edge.position_at(0), edge.position_at(1)]
        else:
            n = max(8, int(edge.length / step))
            seg = [edge.position_at(i / n) for i in range(n + 1)]
        if pts and (seg[0] - pts[-1]).length > 1e-3 and (seg[-1] - pts[-1]).length < 1e-3:
            seg = seg[::-1]
        pts.extend(seg if not pts else seg[1:])
    d = f'M{fmt(pts[0].X)} {fmt(-pts[0].Y)}'
    d += ''.join(f'L{fmt(p.X)} {fmt(-p.Y)}' for p in pts[1:])
    return d + 'Z'


def sketch_path(sketch):
    return ''.join(wire_path(w) for face in sketch.faces() for w in [face.outer_wire()] + list(face.inner_wires()))


def paper_pages(cad):
    """The paper check: the front as you look at it, and the back from
    behind, at full size on US Letter. Lay the real parts on the paper before
    the long prints; anything that does not match its outline is a number to
    change in flux_cad.py."""
    from build123d import Circle, Pos, Rectangle, RectangleRounded, SlotOverall

    def rect(x0, x1, z0, z1, r=0.0):
        w, h = x1 - x0, z1 - z0
        return Pos(x0 + w / 2, z0 + h / 2) * (RectangleRounded(w, h, r) if r else Rectangle(w, h))

    def dots(holes, d):
        return [Pos(x, z) * Circle(d / 2) for x, z in holes]

    c = cad
    sx, sz = c.SCREEN_X0, c.SCREEN_Z0
    px, pz, pw, ph = c.OPENING
    front = ([c.face_outline()],
             [rect(sx, sx + c.screen_outer_w, sz, sz + c.screen_outer_h), rect(px, px + pw, pz, pz + ph, 2.5),
              rect(c.PT3_X0, c.PT3_X0 + c.pt3_w, c.PT3_Z0, c.PT3_Z0 + c.pt3_h),
              rect(c.DBM_X0, c.DBM_X1, c.DBM_Z0, c.DBM_Z0 + c.dbm_w)]
             + dots(c.PT3_HOLES, 2.2) + dots([c.EYE], c.eye_bore) + dots([c.MIC], 2.0) + dots(c.CLAMPS, 2.0),
             [('SCREEN: lay it here, glass down', sx + 82, sz + c.screen_outer_h - 8),
              ('The lit picture should fall inside this window', sx + 82, pz + ph / 2),
              ('HEAT', c.EYE[0] - 25, c.EYE[1] - 4), ('CAMERA', c.EYE[0] - 25, c.EYE[1] - 9),
              ('SOUND', c.DBM_X1 + 11, c.MIC[1] + 2), ('METER', c.DBM_X1 + 11, c.MIC[1] - 3)])

    def b(x):
        return c.BOX_W - x
    mirror = [(b(x), z) for x, z in c.PI_HOLES]
    pd = [(b(x), z) for x, z in c.PD_HOLES]
    back = ([c.face_outline()],
            [rect(b(c.BATT_X1), b(c.BATT_X0), c.BATT_Z0, c.BATT_Z1),
             rect(b(c.PI_X0 + c.pi_w), b(c.PI_X0), c.PI_ZBOT, c.PI_ZBOT + c.pi_d),
             rect(b(c.PD_X0 + c.pd_pcb[0]), b(c.PD_X0), c.PD_Z0, c.PD_Z0 + c.pd_pcb[1]),
             Pos(b(c.CHG_POS[0]), c.CHG_POS[1]) * SlotOverall(*c.chg_hole)]
            + dots(mirror + pd, 2.7) + dots([(b(x), z) for x, z in c.BACK_HOLES], 3.4),
            [('BATTERY: stand it', b((c.BATT_X0 + c.BATT_X1) / 2), 80), ('against this', b((c.BATT_X0 + c.BATT_X1) / 2), 75),
             ('RASPBERRY PI', b(c.PI_X0 + 42), c.PI_ZBOT + 28), ('POWER BOARD', b(c.PI_X0 + 42), c.PD_Z0 + 28),
             ('CHARGE', b(c.CHG_POS[0]), c.CHG_POS[1] + 10)])
    return [('1 of 2: the front', front), ('2 of 2: the back, seen from behind', back)]


def write_paper(cad, path):
    """One HTML file, a page each, sized in millimetres; render.cjs prints it
    to a PDF."""
    pages = []
    ox, oy = (215.9 - cad.BOX_W) / 2, 40.0
    for title, (bold, thin, words) in paper_pages(cad):
        body = ''.join(f'<path d="{sketch_path(s)}" fill="none" stroke="#000" stroke-width="0.5"/>' for s in bold)
        body += ''.join(f'<path d="{sketch_path(s)}" fill="none" stroke="#000" stroke-width="0.25"/>' for s in thin)
        body += ''.join(f'<text x="{fmt(x)}" y="{fmt(-z)}" font-size="4" text-anchor="middle">{w}</text>'
                        for w, x, z in words)
        ruler = '<path d="M0 0H150M0 -3V3M150 -3V3' + ''.join(f'M{10 * i} 0V2' for i in range(1, 15)) + \
            '" fill="none" stroke="#000" stroke-width="0.3"/>'
        pages.append(
            '<svg xmlns="http://www.w3.org/2000/svg" width="215.9mm" height="279.4mm" viewBox="0 0 215.9 279.4">'
            f'<text x="{fmt(ox)}" y="18" font-size="6" font-weight="600">Flux paper check, {title}</text>'
            f'<text x="{fmt(ox)}" y="26" font-size="4">Print at 100% (Actual size). The line at the bottom must measure '
            'exactly 150 mm (5.9 in) on a ruler.</text>'
            f'<g transform="translate({fmt(ox)} {fmt(oy + cad.BOX_H)})">{body}</g>'
            f'<g transform="translate({fmt(ox)} 240)">{ruler}<text x="0" y="9" font-size="4">150 mm</text></g></svg>')
    path.write_text('<!doctype html><meta charset="utf-8"><title>Flux paper check</title>'
                    '<style>@page{size:215.9mm 279.4mm;margin:0}body{margin:0}svg{display:block;break-after:page}'
                    'svg:last-child{break-after:auto}text{font-family:"Segoe UI",Arial,sans-serif}</style>'
                    + ''.join(pages) + '\n', encoding='utf-8', newline='\n')


def write_plate(made, names, path, gap=10.0, bed=200.0):
    """Lay parts out on one bed, each standing on it, in rows no wider
    than `bed`, the group centred, and write them as one .3mf with every
    part named."""
    import zipfile
    from build123d import Pos
    placed, x, y, row_d, width = [], 0.0, 0.0, 0.0, 0.0
    for i, name in enumerate(names):
        part = made[name]
        bb = part.bounding_box()
        w, d = bb.max.X - bb.min.X, bb.max.Y - bb.min.Y
        if x > 0 and x + w > bed:
            x, y, row_d = 0.0, y + row_d + gap, 0.0
        placed.append((f'{name}-{i + 1}' if names.count(name) > 1 else name,
                       Pos(x - bb.min.X, -(y + d) - bb.min.Y, -bb.min.Z) * part))
        x += w + gap
        row_d = max(row_d, d)
        width = max(width, x - gap)
    depth = y + row_d
    centre = Pos(-width / 2, depth / 2, 0)
    # Written by hand rather than through build123d's Mesher, whose check
    # refuses the body's mesh outright; every slicer opens this plain form.
    objects, items = [], []
    for n, (label, part) in enumerate(placed, start=1):
        verts, tris = (centre * part).tessellate(0.01, FACET_ANGLE.get(label, 0.1))
        # Each face comes back with its own copy of the points on its edges;
        # welded, the faces share them and the mesh is closed, which is what a
        # slicer checks before it will print without a repair.
        index, points, remap = {}, [], []
        for v in verts:
            key = (round(v.X, 4), round(v.Y, 4), round(v.Z, 4))
            if key not in index:
                index[key] = len(points)
                points.append(key)
            remap.append(index[key])
        faces = [(remap[a], remap[b], remap[c]) for a, b, c in tris]
        faces = [f for f in faces if len(set(f)) == 3]
        vx = ''.join(f'<vertex x="{a:.4f}" y="{b:.4f}" z="{c:.4f}"/>' for a, b, c in points)
        tx = ''.join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in faces)
        objects.append(f'<object id="{n}" name="{label}" type="model"><mesh>'
                       f'<vertices>{vx}</vertices><triangles>{tx}</triangles></mesh></object>')
        items.append(f'<item objectid="{n}"/>')
    model = ('<?xml version="1.0" encoding="UTF-8"?>'
             '<model unit="millimeter" xml:lang="en-US" '
             'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
             f'<resources>{"".join(objects)}</resources><build>{"".join(items)}</build></model>')
    types = ('<?xml version="1.0" encoding="UTF-8"?>'
             '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
             '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
             '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
             '</Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, text in (('[Content_Types].xml', types), ('_rels/.rels', rels),
                           ('3D/3dmodel.model', model)):
            info = zipfile.ZipInfo(name, date_time=(2026, 12, 19, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, text)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--no-preview', action='store_true', help='skip the pictures')
    args = ap.parse_args()

    sys.path.insert(0, str(HERE))
    import flux_cad as cad
    from build123d import export_step, export_stl, export_gltf

    for folder in ('3mf', 'stl', 'step', 'paper', 'preview'):
        (HERE / folder).mkdir(exist_ok=True)

    body, pill, back = cad.check()      # stops here if anything is wrong
    made = cad.printed_parts(body, pill, back)

    for name, out in PRINTED:
        path = HERE / 'stl' / f'{out}.stl'
        export_stl(made[name], path, tolerance=0.01, angular_tolerance=FACET_ANGLE.get(name, 0.1), ascii_format=True)
        print(f'stl/{out}.stl  {canonical_stl(path)} triangles')

    for out, colour, names in PLATES:
        write_plate(made, names, HERE / '3mf' / f'{out}.3mf')
        print(f'3mf/{out}.3mf  ({colour})')

    write_paper(cad, HERE / 'paper' / 'flux-paper-check.html')
    print('paper/flux-paper-check.html')

    # Each made part on its own first: once a part is inside the assembly it
    # belongs to it, and OpenCascade will not write it out alone.
    for name, part in (('body', body), ('back', back), ('sensor-pill', pill),
                       ('stand', cad.stand()), ('screen-clamp', cad.clamp_part())):
        export_step(part, HERE / 'step' / f'flux-{name}.step', timestamp=STEP_STAMP)
    whole = cad.assembly(body, pill, back)
    export_step(whole, HERE / 'step' / 'flux-assembly.step', timestamp=STEP_STAMP)
    print('step/flux-assembly.step and each made part')
    export_gltf(whole, HERE / 'preview' / 'flux-assembly.glb', binary=True,
                linear_deflection=0.05, angular_deflection=0.2)
    print('preview/flux-assembly.glb')

    # The viewer states the box's size; keep it the model's.
    viewer = HERE / 'viewer' / 'index.html'
    size = f'{cad.BOX_W:g} &times; {cad.BOX_H:g} &times; {cad.BOX_D:g} mm'
    page = re.sub(r'<p class="dims">[^<]*</p>', f'<p class="dims">{size}, one box</p>', viewer.read_text(encoding='utf-8'))
    page = re.sub(r'const BOX = \{[^}]*\};', f'const BOX = {{ w: {cad.BOX_W:g}, h: {cad.BOX_H:g}, d: {cad.BOX_D:g}, '
                  f'tilt: {cad.tilt:g}, lift: {round(cad.stand_world_lift(), 2):g}, '
                  f'armTilt: {cad.arm_tilt:g}, armLift: {round(cad.arm_world_lift(), 2):g} }};', page)
    viewer.write_text(page, encoding='utf-8', newline='\n')

    if not args.no_preview:
        r = subprocess.run(['node', str(HERE / 'viewer' / 'render.cjs')], cwd=HERE)
        if r.returncode:
            sys.exit('the pictures failed; see above')


if __name__ == '__main__':
    main()
