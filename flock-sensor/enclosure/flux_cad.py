#!/usr/bin/env python3
"""Flux, one box: the enclosure as a solid model.

    python flux_cad.py            # build and check everything

The box holds a seven inch screen, a Raspberry Pi 5 with a 4G board on top of
it, a battery and its power board, and two sensors side by side in a cream pill on the front: a heat
camera that counts people and a meter that reads how loud the room is.

Built with build123d on OpenCascade, the kernel FreeCAD uses, so the parts
are true solids with real fillets, and the STEP files open in Fusion 360,
Onshape, SolidWorks or FreeCAD as editable bodies. step/flux-assembly.step is
the whole box with every part inside it, named and coloured.

Every printed part prints with no supports: the body stands on its front,
and everything inside it grows straight up from that front or out of a wall
by no more than 45 degrees. overhang_report() checks it on the mesh itself.

THE FRAME, as the box stands on the table facing you:
    X  across, left to right,   0 .. BOX_W
    Y  depth, front to back,    0 = the front face
    Z  height,                  0 = the table
All dimensions in millimetres. Every number is named here once; a measurement
that turns out wrong is a one-line change and a re-run. Values off a drawing
say where they came from. Values that are still guesses say MEASURE, and the
box is drawn with room to spare around each of them.
"""

import argparse
import math
import sys
from pathlib import Path

from build123d import (Align, Axis, Box, Color, Compound, Cone, Cylinder, Location, Plane, Polygon, Pos,
                       RectangleRounded, Rot, Circle, SlotOverall, Text, Sphere, HexLocations, Vector,
                       extrude, fillet, chamfer)

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parent / 'flux-assets'
FONT_WORDMARK = ASSETS / 'Flock-Fraunces-Wordmark-Black.ttf'
FONT_LABEL = ASSETS / 'Flock-Hanken-Grotesk-Medium.ttf'


def flat_font(path):
    """The font with its overlapping outlines merged.

    The brand's fonts keep the overlapping contours a variable font is built
    from. A renderer fills those by the nonzero rule and nobody notices, but a
    solid modeller turns each contour into its own face: the G came out as an
    invalid face and dropped, and the hole in an A or an R came out as a second
    face sitting on top of the letter, which the laser would have engraved
    solid. fontTools merges the overlaps first, into a copy in the temp folder.
    """
    import tempfile
    from fontTools.ttLib import TTFont
    from fontTools.ttLib.removeOverlaps import removeOverlaps
    out = Path(tempfile.gettempdir()) / 'flux-fonts' / Path(path).name
    if not out.exists() or out.stat().st_mtime < Path(path).stat().st_mtime:
        out.parent.mkdir(parents=True, exist_ok=True)
        font = TTFont(str(path))
        removeOverlaps(font)
        font.save(str(out))
    return str(out)


# ===========================================================================
# MEASURED, from datasheets, drawings and labels.
# ===========================================================================

# The screen: ROADOM 7 inch 1024x600 HDMI (board Z3-7), landscape. Its
# listing gives 6.5 x 4.8 in, 0.5 in deep; the 7 inch 1024x600 panel on it is
# the common 164.9 wide one with a 154.21 x 85.92 lit area. The board is 107
# tall with an ear 7.8 above and below. Its screw holes are not used: ROADOM
# publishes no drawing of them, so four printed clamps hold the board by its
# edges instead, wherever the holes really are.
screen_outer_w = 164.9
screen_outer_h = 122.7
screen_active_w = 154.2        # the lit area: centred side to side on the panel,
screen_active_h = 85.9         # and a little lower than centre top to bottom
screen_border_l = 5.35
screen_border_b = 19.9
screen_thick = 14.5            # front of the glass to the back of its HDMI socket: 12.7 listed, plus the socket
screen_glass_depth = 6.4       # front of the glass to the front of the ears (the board): the panel stack
screen_pcb = 1.6               # MEASURE: the board itself; the clamps take up a millimetre either way
screen_bare = 7.0              # MEASURE: the strip at each end of the board, by the ears, that a clamp may touch
# On its back along its LEFT edge as you face it: the "5V+Touch" micro-USB,
# opening sideways out of that edge, and the flat HDMI ribbon socket at the
# bottom. Read off the maker's photograph of the back.
screen_touch_z = 47.3          # board bottom (the ears) to the "5V+Touch" port
screen_touch_in = 2.0          # MEASURE: its mouth, in from the edge
screen_fpc_x = 12.0            # MEASURE: the ribbon socket, in from the left edge
screen_fpc_z0 = 16.0           # and up from the bottom
screen_fpc_z1 = 34.0
glass_below = 11.3             # board bottom to the glass's lower edge: the ear, and half of 107 less 100
glass_above = 11.3             # glass's upper edge to the board top

# The battery: Anker Prime 20K 200W, A1336: 126.9 x 54.6 x 49.6 (Anker). It
# stands on its dock-contact end; its three ports face up.
batt_len = 126.9
batt_wid = 54.6
batt_thk = 49.6

# Raspberry Pi 5 (drawing RP-008347). Its own frame: X from the microSD end,
# Y from the edge with the USB-C and both micro HDMI. Seen from its parts side
# with that edge at the bottom, the 40 pins run along the top and the USB and
# Ethernet are at the right: the board's ordinary picture, and how it sits.
pi_w = 85.0
pi_d = 56.0
pi_pcb = 1.4
pi_under = 1.9
pi_hole_inset = 3.5
pi_hole_dx = 58.0
pi_hole_dy = 49.0
pi_pins_h = 8.5                # the 40-pin header, above the board
cooler_h = 12.5                # Raspberry Pi Active Cooler, to its fan screws
jumper_h = 22.5                # a jumper's housing on one of those pins, and its bend
# Waveshare SIM7600G-H 4G board on 18 mm standoffs and a long-pin stacking
# header: over an Active Cooler a board needs 15 mm or more, and this one has
# a regulator and its SIM holder underneath. Its pins come through on top.
hat_gap = 18.0
hat_w = 65.0
hat_pcb = 1.6
hat_parts_h = 3.0
hat_pins_h = 6.0
antenna_size = (14.0, 95.0, 1.2)   # the stick-on LTE strip, off its own drawing: across, long, thick

# PureThermal 3 with the Lepton 3.5 (GroupGets drawing Rev 2): 25.8 wide, 28.9
# tall, four M2 holes on a 20.7 x 23.9 grid. USB-C on the Lepton side, middle
# of the bottom edge; the Lepton's centre 7.6 below the top edge.
pt3_w = 25.8
pt3_h = 28.9
pt3_hole_dx = 20.7
pt3_hole_dy = 23.9
pt3_lepton_top = 7.6
lepton_h = 7.14                # the Lepton in its socket, above the board
lepton_body = (11.8, 12.7)     # its outline
lepton_lens = 6.0              # MEASURE: the lens opening on its face
lepton_half = 35.5             # half its 71 degree diagonal view
pt3_back_h = 2.55              # the tallest part on the board's back
usbc_plug_room = 11.0          # a right-angle USB-C plug under its bottom edge

# PCB Artists I2C decibel meter: 19.05 x 26.67 (their drawing); the microphone
# hears through a hole in the board's bare back, on its centre line, 11.09
# from the end its five-pin plug is at. The board lies on its side with that
# end to the right, so the plug has open space whether it leaves the end of
# the board or stands up from it.
dbm_w = 19.05
dbm_h = 26.67
dbm_port = 11.09
dbm_stack = 22.0               # board, connector, plug, and the wires' bend, if the plug stands up
dbm_side = 20.0                # the same past the board's end, if it leaves sideways

# ===========================================================================
# DESIGN CHOICES
# ===========================================================================

wall = 2.5                     # the printed sides
front_t = 3.0                  # the printed front
corner_r = 12.0                # the box's corners as you face it
edge_front = 2.4               # the front edge: a 45 degree bevel, because that edge lies on the print bed
edge_soft = 5.0                # and where the bevel meets the sides, rounded away
edge_back = 1.2                # the body's back edge, rounded
inner_r = corner_r - wall      # inside, following the outside, so the wall is even all round
lip = 1.6                      # the front's thickness in front of the screen's glass
screen_clear = 1.0             # round the screen in its pocket: its size is the listing's, not a drawing's
screen_border = 2.5            # the screen's own black glass showing round its picture
side_room = 9.0                # beside the screen, each side: the touch plug on the left
cable_gap = 4.0                # behind the screen: the touch cable and the video ribbon
strip_h = 48.0                 # the strip under the screen, base included
batt_pad = 3.5                 # the battery stands on a pad, its corner clear of the inside curve
batt_room = 1.5                # spare round the battery: Anker's figures are nominal
fence_h = 40.0                 # the walls that hold the battery's foot: under the screen, so it drops straight in
fence_t = 1.6

pill_h = 21.0                  # the cream pill under the screen: the heat camera's eye and the sound meter's grille
eye_dx = 15.4                  # each of them, off the middle of the box
pill_t = 2.4                   # it sits on the front, not in it
pill_bevel = 0.8
collar = 2.4                   # its two collars, pushed through the front to set and hold it
collar_gap = 0.15              # round each collar in its hole
grille_dot = 1.7               # the sound grille: 19 holes
grille_pitch = 2.9
mic_bore = 10.2                # behind the grille: the meter's hole, or a 9.7 mm microphone capsule, looks through it

logo_depth = 0.8               # the wordmark, pressed in and filled cream
wordmark = 'Flux'
wordmark_size = 9.0

insert_dia = 4.2               # the brass M3 x 4 inserts, 4.2 across
insert_depth = 7.0
screw_dia = 3.4                # M3 clearance
post_r = 4.0                   # the back's four posts, front to back
pi_screw_dia = 2.7             # M2.5 clearance
pi_spacer = 5.0                # back to the Pi's board: printed on the back, no loose spacers
m2_pilot = 1.7                 # M2 screws cut their own thread in these

# The screen's clamps: four turn buttons. Each is screwed to a post beside the
# screen and reaches over the edge of its board.
clamp_t = 2.4
clamp_w = 7.2
clamp_reach = 11.0             # its tip, from its screw
clamp_drop = 0.5               # the post stops this far short of the board's back, so the screw pulls the clamp down

back_t = 3.0                   # the printed back
screw_seat = 1.6               # what is left of it under the heads of the Pi's and the power board's screws
screw_skin = 0.2               # one printed layer closing each of those holes: the printer bridges it, the screw pushes through it
# The one opening on the back. Adafruit #6069, a round USB-C panel socket with
# an M12 thread, fills it; with no socket, a USB-C cable's own plug fits
# through it and goes straight into the battery.
chg_hole = (14.6, 12.4)
chg_flange = (18.0, 6.0)       # its flange, inside: across, deep (its drawing)
chg_tail = (11.0, 30.0)        # its tail: across, and how far it reaches in with the cable's bend

# The power board between the battery and the Pi: 52Pi's "RPi5 PD Power"
# (EP-0225). A Pi 5 wants 5 V at 5 A and a power bank's own 5 V stops at 3 A,
# which leaves the Pi's USB ports on a trickle; this asks the battery for 15 V
# over USB-C PD and gives the Pi 5.15 V at 5 A through its USB-C, which the
# Pi reads as a full supply. The board is the Pi's size with the Pi's four
# holes, and stands on the four M2.5 x 18 brass pillars it comes with.
# 52Pi's drawing: 87 x 57 over its connectors.
pd_pcb = (85.0, 56.0, 1.6)
pd_pillar = 18.0
pd_parts_h = 4.0               # most of its parts; the capacitor and the jacks stand taller
pd_out_u = 10.8                # its OUTPUT USB-C, on the bottom edge, from the left: 52Pi's scaled photo
pd_in_v = 21.0                 # its INPUT USB-C, on the right edge, up from the bottom: the same

mount_nut_af = 11.4            # a 1/4"-20 hex nut, across its flats, with clearance
mount_nut_th = 5.8
mount_boss = 16.0              # round the nut
# The arm bought for the wall: CAMVATE's 1/4"-20 mini ball head on a post
# (sold as a pair, 24007), 120 mm tall in all, measured off CAMVATE's
# drawing: an oval foot 50 x 28 x 5 with two screw holes, a 13.3 mm post, the
# ball head (a 23 mm body with a wing knob, and a slot that lets it tilt 90
# degrees), a 22 mm knurled wheel, and a 1/4"-20 screw about 7.3 mm proud of
# the wheel. Rated 2 kg; the box is about 1.3.
mount_floor = 1.2              # under the nut: thin, so the arm's short screw still takes four threads of it
arm_screw = 6.3                # past the knurled wheel, scaled off CAMVATE's photo
arm_wheel = (24.5, 4.6)        # diameter, thickness
arm_ball = 8.5                 # radius; its centre 15.7 under the wheel
arm_head = (23.0, 23.3)        # the ball head's body: diameter, length
arm_post = (13.3, 65.0)        # diameter, length
arm_foot = (50.0, 28.0, 5.0)
arm_tilt = 15.0                # how far the box looks down, on the wall

# The stand: a cream wedge the box leans back on, like a desk display. One
# 1/4"-20 screw up through it into the box's mount nut holds them together;
# without it the box stands upright on its own or goes on the wall mount.
tilt = 12.0                    # degrees the box leans back on the stand
stand_w = 130.0                # narrower than the box, so the box floats over it
stand_back = 9.0               # its height under the box's back edge: room for a thumbscrew's head underneath
stand_inset = 6.0              # how far it stands back from the box's front face
stand_seat = 5.5               # from the screw head's seat up to the box's base
stand_screw_len = 15.9         # 1/4"-20 x 5/8": through 5.5 of stand, the base and all of the nut

# ===========================================================================
# DERIVED. Nothing below here is a setting.
# ===========================================================================

IN_W = screen_outer_w + 2 * side_room
BOX_W = IN_W + 2 * wall
BOX_H = strip_h + screen_outer_h + 2.0 + wall
IN_X0, IN_X1 = wall, BOX_W - wall
IN_Z0, IN_Z1 = wall, BOX_H - wall

SL_Y0 = lip                                # the screen's glass, just behind the front's lip
FRONT_Y = front_t                          # the front's inside face
SCREEN_Y1 = SL_Y0 + screen_thick           # back of the screen
LAY_Y0 = SCREEN_Y1 + cable_gap             # the layer behind the screen starts here
BATT_Y1 = LAY_Y0 + batt_thk
SL_Y1 = BATT_Y1 + batt_room                # the body's back
BOX_D = SL_Y1 + back_t

SCREEN_X0 = (BOX_W - screen_outer_w) / 2
SCREEN_Z0 = strip_h
EAR_Y0 = SL_Y0 + screen_glass_depth        # the board's front
PCB_Y1 = EAR_Y0 + screen_pcb               # and its back, where the clamps press
# The clamps' screws: beside the board, level with the bottom ears and just
# under the top ones, clear of the corner posts behind them.
CLAMP_X = (IN_X0 + 4.0, IN_X1 - 4.0)
CLAMP_Z = (SCREEN_Z0 + 5.0, SCREEN_Z0 + screen_outer_h - 11.2)
CLAMPS = [(x, z) for x in CLAMP_X for z in CLAMP_Z]
CLAMP_POST_Y = PCB_Y1 - clamp_drop

# The two sensors in the pill, mirrored about the middle: the heat camera on
# the left, the sound meter on the right.
EYE_X = BOX_W / 2 - eye_dx
PT3_X0 = EYE_X - pt3_w / 2
PT3_Z0 = IN_Z0 + usbc_plug_room
EYE = (EYE_X, PT3_Z0 + pt3_h - pt3_lepton_top)
LENS_Y = FRONT_Y + 0.5                     # the Lepton's face
PT3_FACE = LENS_Y + lepton_h               # the PT3 board's Lepton side
PT3_HOLES = [(EYE[0] + sx * pt3_hole_dx / 2, PT3_Z0 + pt3_h / 2 + sz * pt3_hole_dy / 2)
             for sx in (-1, 1) for sz in (-1, 1)]
MIC = (BOX_W / 2 + eye_dx, EYE[1])
DBM_X1 = MIC[0] + dbm_port                 # the meter's board: its plug end,
DBM_X0 = DBM_X1 - dbm_h                    # and its other end
DBM_Z0 = MIC[1] - dbm_w / 2
PILL_C = (BOX_W / 2, EYE[1])
pill_w = 2 * eye_dx + pill_h               # its round ends are centred on the two sensors
PILL_Y0 = -pill_t                          # the pill's front face
# The front's opening: the picture, and a thin border of the screen's own glass.
OPENING = (SCREEN_X0 + screen_border_l - screen_border, SCREEN_Z0 + screen_border_b - screen_border,
           screen_active_w + 2 * screen_border, screen_active_h + 2 * screen_border)
# The wordmark, low in the strip under the pill.
LOGO_C = (BOX_W / 2, (edge_front + PILL_C[1] - pill_h / 2) / 2 + 0.6)

BATT_X0 = IN_X0 + batt_pad
BATT_X1 = BATT_X0 + batt_wid
BATT_Z0 = IN_Z0 + batt_pad
BATT_Z1 = BATT_Z0 + batt_len
FENCE_X = BATT_X1 + batt_room              # the wall between the battery's foot and the Pi

PI_X0 = IN_X1 - 24.5 - pi_w
PI_ZBOT = IN_Z0 + 13.5
PI_BACK = SL_Y1 - pi_spacer
PI_FRONT = PI_BACK - pi_pcb
PI_HOLES = [(PI_X0 + pi_hole_inset + hx, PI_ZBOT + pi_hole_inset + hy)
            for hx in (0, pi_hole_dx) for hy in (0, pi_hole_dy)]
# The power board on the back over the Pi: high enough that the right-angle
# plug under its output clears the Pi's header. Its parts face forward.
PD_X0 = PI_X0
PD_Z0 = PI_ZBOT + pi_d + 7.0
PD_Y1 = SL_Y1 - pd_pillar                  # its back face, on the pillars
PD_Y0 = PD_Y1 - pd_pcb[2]                  # its front face
PD_HOLES = [(PD_X0 + pi_hole_inset + hx, PD_Z0 + pi_hole_inset + hy)
            for hx in (0, pi_hole_dx) for hy in (0, pi_hole_dy)]
PD_OUT = (PD_X0 + pd_out_u, PD_Y0 - 1.7, PD_Z0)            # opening down
PD_IN = (PD_X0 + pd_pcb[0], PD_Y0 - 1.7, PD_Z0 + pd_in_v)  # opening right
# The charging hole, high on the back and near the battery's ports.
CHG_POS = (PI_X0 + 4.0, IN_Z1 - 21.0)
# The nut in the base, in the middle from side to side. It sits between the
# heat camera's plug in front and the 4G board's plug behind, which hangs down
# to a few millimetres off the base.
MOUNT_C = (BOX_W / 2, 29.5)
# The 4G antenna: stuck on end to the inside of the right wall, past the ends
# of the Pi's USB plugs, its lead off the bottom. x, y0, y1, z0, z1.
ANTENNA = (IN_X1 - 0.1, 34.0, 34.0 + antenna_size[0], 12.0, 12.0 + antenna_size[1])

CORNER_IN = wall + post_r                  # beside the screen, so it drops straight in between the posts
# The lower left one stands past the battery, which fills that corner.
BACK_HOLES = [(CORNER_IN, BOX_H - CORNER_IN), (BOX_W - CORNER_IN, BOX_H - CORNER_IN),
              (FENCE_X + post_r + 0.4, CORNER_IN), (BOX_W - CORNER_IN, CORNER_IN)]


def view_dia(y, spare=1.0):
    """How wide the heat camera's view is at depth y, at its widest (the
    diagonal), with `spare` round it."""
    return lepton_lens + 2 * (LENS_Y - y) * math.tan(math.radians(lepton_half)) + spare


eye_bore = view_dia(0.0) + 1.6             # inside the pill's collar, at the front's face
eye_face = max(view_dia(PILL_Y0 - 1.0), eye_bore)    # at the pill's face, with room for a millimetre of tape behind it
eye_collar = eye_bore + 2.4                # the collars, outside
mic_collar = mic_bore + 3.0


# ===========================================================================
# Helpers. Everything is placed in the box's frame directly.
# ===========================================================================

def span(x0, x1, y0, y1, z0, z1):
    return Pos(min(x0, x1), min(y0, y1), min(z0, z1)) * Box(
        abs(x1 - x0), abs(y1 - y0), abs(z1 - z0), align=(Align.MIN, Align.MIN, Align.MIN))


def cyl_y(x, y0, z, d, length):
    """A cylinder along +Y from y0."""
    return Pos(x, y0, z) * Rot(-90, 0, 0) * Cylinder(d / 2, length, align=(Align.CENTER, Align.CENTER, Align.MIN))


def cyl_x(x0, y, z, d, length):
    return Pos(x0, y, z) * Rot(0, 90, 0) * Cylinder(d / 2, length, align=(Align.CENTER, Align.CENTER, Align.MIN))


def cyl_z(x, y, z0, d, length):
    return Pos(x, y, z0) * Cylinder(d / 2, length, align=(Align.CENTER, Align.CENTER, Align.MIN))


def xz_plane(y, flip=False):
    """A plane whose local x is the box's X (or -X seen from behind) and local
    y is the box's Z, at depth y. Its normal points toward the front (-Y), or
    toward the back when flipped."""
    if flip:
        return Plane(origin=(BOX_W, y, 0), x_dir=(-1, 0, 0), z_dir=(0, 1, 0))
    return Plane(origin=(0, y, 0), x_dir=(1, 0, 0), z_dir=(0, -1, 0))


def slab(sketch, y0, y1, flip=False):
    """Extrude a sketch drawn in (x, z) to fill y0 .. y1."""
    if flip:
        return extrude(xz_plane(y0, flip=True) * sketch, amount=y1 - y0)
    return extrude(xz_plane(y1) * sketch, amount=y1 - y0)


def face_outline(inset=0.0, r=None):
    rr = corner_r - inset if r is None else r
    return Pos(BOX_W / 2, BOX_H / 2) * RectangleRounded(BOX_W - 2 * inset, BOX_H - 2 * inset, max(0.05, rr))


def pi_box(X0, X1, Y0, Y1, H0, H1):
    """A box in the Pi's own frame: X along the board, Y up from its bottom
    (USB-C) edge, H out of its parts side toward the screen."""
    return span(PI_X0 + X0, PI_X0 + X1, PI_FRONT - H0, PI_FRONT - H1, PI_ZBOT + Y0, PI_ZBOT + Y1)


def volume(shape):
    return sum(s.volume for s in shape.solids()) if shape else 0.0


# ===========================================================================
# THE BODY: one printed part, the front and the four sides, with everything
# the parts inside screw or drop into. It prints standing on its front face
# with no supports.
# ===========================================================================

def screen_opening():
    x, z, w, h = OPENING
    return Pos(x + w / 2, z + h / 2) * RectangleRounded(w, h, 2.5)


def outer_shape():
    """The body's outside, solid: its front edge a 45 degree bevel that rounds
    away into the sides, its back edge softly rounded. A round front edge
    would start on the print bed as a wafer overhanging almost flat."""
    def ring(shape, y):
        return [e for e in shape.edges() if abs(e.bounding_box().min.Y - y) < 1e-3
                and abs(e.bounding_box().max.Y - y) < 1e-3]
    body = slab(face_outline(), 0, SL_Y1)
    body = chamfer(ring(body, 0), edge_front)
    body = fillet(ring(body, edge_front), edge_soft)
    return fillet(ring(body, SL_Y1), edge_back)


def sleeve():
    outer = outer_shape()
    body = outer - slab(face_outline(wall, inner_r), FRONT_Y, SL_Y1 + 1)
    # The screen's pocket, sunk into the front to a 1.6 mm lip, and the
    # opening that shows the picture and a thin border of the glass.
    c = screen_clear
    body -= span(SCREEN_X0 - c, SCREEN_X0 + screen_outer_w + c, SL_Y0, FRONT_Y + 1,
                 SCREEN_Z0 - c, SCREEN_Z0 + screen_outer_h + c)
    body -= slab(screen_opening(), -1, SL_Y0 + 0.01)
    body -= slab(logo_sketch(), -1, logo_depth)

    # The heat camera's four posts, M2 screws from behind.
    for x, z in PT3_HOLES:
        body += cyl_y(x, FRONT_Y - 0.5, z, 4.6, PT3_FACE - FRONT_Y + 0.5)

    # The sound meter's frame: three low walls round its board, open at its
    # plug's end. The board sticks down inside it on foam tape.
    g, t = 0.25, 1.2
    body += span(DBM_X0 - g - t, DBM_X1, FRONT_Y - 0.5, FRONT_Y + 3.0, DBM_Z0 - g - t, DBM_Z0 + dbm_w + g + t) - \
        span(DBM_X0 - g, DBM_X1 + 1, FRONT_Y - 1, FRONT_Y + 4.0, DBM_Z0 - g, DBM_Z0 + dbm_w + g)

    # The screen's clamp posts, one block each, out of the side wall.
    for x, z in CLAMPS:
        x0, x1 = (IN_X0 - 0.5, x + 3.6) if x < BOX_W / 2 else (x - 3.6, IN_X1 + 0.5)
        body += span(x0, x1, FRONT_Y - 0.5, CLAMP_POST_Y, z - 4.0, z + 4.0)

    # The back's four posts, the whole depth of the box, filled to the walls
    # they stand against.
    for x, z in BACK_HOLES:
        body += cyl_y(x, FRONT_Y - 0.5, z, 2 * post_r, SL_Y1 - FRONT_Y + 0.5)
        body += span(x - post_r, x + post_r, FRONT_Y - 0.5, SL_Y1, z, IN_Z0 - 0.5 if z < BOX_H / 2 else IN_Z1 + 0.5)

    # The battery's corner: the pad it stands on, a wall between its foot and
    # the Pi, and two ribs in front that keep it off the back of the screen.
    body += span(BATT_X0 + 2, BATT_X1 - 2, FRONT_Y - 0.5, BATT_Y1 - 2, IN_Z0 - 0.5, BATT_Z0)
    body += span(FENCE_X, FENCE_X + fence_t, FRONT_Y - 0.5, SL_Y1 - 1.0, IN_Z0 - 0.5, fence_h)
    for x in (BATT_X0 + 10.0, BATT_X1 - 10.0):
        body += span(x - 0.8, x + 0.8, FRONT_Y - 0.5, LAY_Y0 - 0.4, IN_Z0 - 0.5, fence_h)

    # The mount's boss, a 1/4"-20 nut dropped in from inside, with a 45
    # degree ramp under it so it prints in the open.
    top = mount_floor + mount_nut_th + 1.0
    x, y = MOUNT_C
    r = mount_boss / 2
    body += cyl_z(x, y, 0.5, mount_boss, top - 0.5)
    foot, rise = IN_Z0 - 0.5, top - (IN_Z0 - 0.5)
    ramp = Polygon((y - r - rise, foot), (y, foot), (y, top), (y - r, top), align=None)
    body += extrude(Plane(origin=(x - r, 0, 0), x_dir=(0, 1, 0), z_dir=(1, 0, 0)) * ramp, amount=2 * r)

    # --- cuts ---
    for x, z in CLAMPS:
        body -= cyl_y(x, CLAMP_POST_Y - 5.0, z, m2_pilot, 5.01)
    for x, z in BACK_HOLES:
        body -= cyl_y(x, SL_Y1 - insert_depth, z, insert_dia, insert_depth + 0.01)
    for x, z in PT3_HOLES:
        body -= cyl_y(x, FRONT_Y + 0.5, z, m2_pilot, 20)
    # The pill's two collars go through these; the sensors look out of them.
    body -= cyl_y(EYE[0], -1, EYE[1], eye_collar + 2 * collar_gap, FRONT_Y + 1.5)
    body -= cyl_y(MIC[0], -1, MIC[1], mic_collar + 2 * collar_gap, FRONT_Y + 1.01)
    # The mount: the bolt's hole up through the base, and the nut's pocket.
    body -= cyl_z(MOUNT_C[0], MOUNT_C[1], -1, 6.8, 20)
    body -= extrude(Plane.XY.offset(mount_floor) * Pos(*MOUNT_C) * RegularHex(mount_nut_af), amount=20)

    # No vents in the body: the top, the sides and the front stay clean, and
    # the air goes in low and out high through dot grilles in the back.
    # Nothing added inside may show outside: trim to the rounded outline.
    return body & outer


def logo_sketch():
    return Pos(*LOGO_C) * Text(wordmark, font_size=wordmark_size * 1.38, font_path=flat_font(FONT_WORDMARK),
                               align=(Align.CENTER, Align.CENTER))


def logo_inlay():
    """The wordmark as its own part, filling its 0.8 mm pocket: printed in cream
    on a multi-colour printer, or painted in with a cream paint pen instead."""
    return slab(logo_sketch(), 0, logo_depth)


# ===========================================================================
# THE PILL, the back, and the small printed parts.
# ===========================================================================

def grille_sketch():
    """Nineteen holes: one, six round it, twelve round those."""
    ring = [(grille_pitch * math.cos(math.radians(60 * i)), grille_pitch * math.sin(math.radians(60 * i)))
            for i in range(7)]
    pts = [(0.0, 0.0)] + ring[:6]
    for a, b in zip(ring, ring[1:]):
        pts += [(2 * a[0], 2 * a[1]), (a[0] + b[0], a[1] + b[1])]
    dots = [Pos(MIC[0] + x, MIC[1] + z) * Circle(grille_dot / 2) for x, z in pts]
    return sum(dots[1:], dots[0])


def sensor_pill():
    """The cream pill. It sits on the front; behind it two collars push
    through the front's two holes, which sets it straight. The heat camera
    looks out of a flared eye, cut to its view; the meter hears through the
    grille. Prints face down."""
    x, z = PILL_C
    part = slab(Pos(x, z) * RectangleRounded(pill_w, pill_h, pill_h / 2 - 0.01), PILL_Y0, 0)
    part = chamfer([e for e in part.edges() if abs(e.bounding_box().max.Y - PILL_Y0) < 1e-3], pill_bevel)
    part += cyl_y(EYE[0], -0.5, EYE[1], eye_collar, collar + 0.5)
    part += cyl_y(MIC[0], -0.5, MIC[1], mic_collar, collar + 0.5)
    # The eye: widest at the face, straight through the collar.
    part -= cyl_y(EYE[0], -0.01, EYE[1], eye_bore, collar + 1)
    part -= Pos(EYE[0], PILL_Y0, EYE[1]) * Rot(-90, 0, 0) * \
        Cone(eye_face / 2, eye_bore / 2, pill_t, align=(Align.CENTER, Align.CENTER, Align.MIN))
    part -= cyl_y(MIC[0], PILL_Y0 + 1.4, MIC[1], mic_bore, 20)
    return part - slab(grille_sketch(), PILL_Y0 - 1, PILL_Y0 + 2)


def back_cut_sketch():
    """Seen from behind: a = BOX_W - x, b = z."""
    def a(x):
        return BOX_W - x
    sk = face_outline()
    for x, z in BACK_HOLES:
        sk -= Pos(a(x), z) * Circle(screw_dia / 2)
    sk -= Pos(a(CHG_POS[0]), CHG_POS[1]) * SlotOverall(*chg_hole)
    # Air: in low behind the Pi's board, out high over it. Two fields of
    # 2.6 mm holes on a hex grid, the look of a speaker cloth.
    for cx, cz, nx, nz in ((PI_X0 + 34.0, PI_ZBOT + 25.0, 10, 8), (PI_X0 + 42.5, 112.0, 16, 7)):
        dots = [loc * Circle(1.3) for loc in HexLocations(2.4, nx, nz)]
        sk -= Pos(a(cx), cz) * sum(dots[1:], dots[0])
    return sk


def back_mark_sketch():
    charge = Pos(BOX_W - CHG_POS[0], CHG_POS[1] + 13.0) * Text(
        'CHARGE', font_size=4.0 * 1.38, font_path=flat_font(FONT_LABEL), align=(Align.CENTER, Align.CENTER))
    mark = Pos(BOX_W - (BATT_X0 + BATT_X1) / 2, 30.0) * Text(
        wordmark, font_size=12 * 1.38, font_path=flat_font(FONT_WORDMARK), align=(Align.CENTER, Align.CENTER))
    return charge + mark


def back_sheet():
    """The printed back. Its outside lies on the bed; the Pi's four spacers
    stand up from its inside. The screws for the Pi and the power board come
    from outside, their heads sunk into it; one thin layer is left across each
    hole, because a ring printed over a wider hole would start in mid-air."""
    part = slab(face_outline(), SL_Y1, BOX_D, flip=True)
    part = chamfer([e for e in part.edges() if abs(e.bounding_box().min.Y - BOX_D) < 1e-3], 1.0)
    part = part & slab(back_cut_sketch(), SL_Y1 - 1, BOX_D + 1, flip=True)
    for x, z in PI_HOLES:
        part += cyl_y(x, PI_BACK, z, 6.0, pi_spacer + 0.5)
    for x, z in PI_HOLES + PD_HOLES:
        part -= cyl_y(x, PI_BACK - 1, z, pi_screw_dia, SL_Y1 + screw_seat - screw_skin - PI_BACK + 1)
        part -= cyl_y(x, SL_Y1 + screw_seat, z, 5.6, back_t)
    return part - slab(back_mark_sketch(), BOX_D - 0.6, BOX_D + 1, flip=True)


def clamp_part(x=0.0, z=0.0, y=0.0, toward=1):
    """One of the screen's four clamps, its screw at (x, z), its front face at
    y, reaching right (toward=1) or left."""
    length = clamp_reach + clamp_w / 2
    sk = Pos(x + toward * (length / 2 - clamp_w / 2), z) * SlotOverall(length, clamp_w)
    return slab(sk - Pos(x, z) * Circle(1.2), y, y + clamp_t)


def screen_clamps():
    """All four, where they go."""
    parts = [clamp_part(x, z, PCB_Y1, 1 if x < BOX_W / 2 else -1) for x, z in CLAMPS]
    return Compound(children=parts)


def RegularHex(across_flats):
    from build123d import RegularPolygon
    return RegularPolygon(across_flats / math.sqrt(3), 6, major_radius=True)


# ===========================================================================
# WHAT GOES INSIDE. Each part is drawn to its datasheet's outline, with the
# room its plugs need, and named for what it is.
# ===========================================================================

def screen_body():
    x0, x1 = SCREEN_X0, SCREEN_X0 + screen_outer_w
    z0, z1 = SCREEN_Z0, SCREEN_Z0 + screen_outer_h
    glass = span(x0, x1, SL_Y0, EAR_Y0, z0 + glass_below, z1 - glass_above)
    board = span(x0, x1, EAR_Y0, PCB_Y1, z0, z1)
    # The parts on its back, everywhere but the bare ends by the ears.
    back = span(x0, x1, PCB_Y1, SCREEN_Y1, z0, z1)
    for a, b in ((x0 - 1, x0 + screen_bare), (x1 - screen_bare, x1 + 1)):
        back -= span(a, b, PCB_Y1 - 1, SCREEN_Y1 + 1, z0 - 1, z0 + 11)
        back -= span(a, b, PCB_Y1 - 1, SCREEN_Y1 + 1, z1 - 17, z1 + 1)
    return glass + board + back


def touch_plug():
    return span(IN_X0 + 0.3, SCREEN_X0 + screen_touch_in, EAR_Y0, SCREEN_Y1 + 3,
                SCREEN_Z0 + screen_touch_z - 5, SCREEN_Z0 + screen_touch_z + 5)


def touch_cable():
    return span(IN_X0 + 0.3, PI_X0 + pi_w + 2, SCREEN_Y1 + 0.2, LAY_Y0 - 0.2,
                SCREEN_Z0 + screen_touch_z - 1.8, SCREEN_Z0 + screen_touch_z + 1.8)


def video_ribbon():
    return span(SCREEN_X0 + screen_fpc_x, PI_X0 + 40, SCREEN_Y1 + 0.2, SCREEN_Y1 + 1.2,
                SCREEN_Z0 + screen_fpc_z0, SCREEN_Z0 + screen_fpc_z1)


def camera_body():
    board = span(PT3_X0, PT3_X0 + pt3_w, PT3_FACE, PT3_FACE + 1.6 + pt3_back_h, PT3_Z0, PT3_Z0 + pt3_h)
    lepton = span(EYE[0] - lepton_body[1] / 2, EYE[0] + lepton_body[1] / 2, FRONT_Y + 0.5, PT3_FACE,
                  EYE[1] - lepton_body[0] / 2, EYE[1] + lepton_body[0] / 2)
    return board + lepton


def camera_plug():
    return span(EYE[0] - 6.5, EYE[0] + 6.5, PT3_FACE - 4.5, LAY_Y0 + 4, IN_Z0 + 0.3, PT3_Z0)


def battery_body():
    b = span(BATT_X0, BATT_X1, LAY_Y0, BATT_Y1, BATT_Z0, BATT_Z1)
    return fillet(b.edges().filter_by(Axis.Z), 4.0)


def battery_plugs():   # right-angle plugs out of its top end
    return span(BATT_X0 + 4, BATT_X1 - 4, LAY_Y0 + 4, BATT_Y1 - 4, BATT_Z1, BATT_Z1 + 21)


def meter_body():
    """The sound meter's board and the parts that may stand on it."""
    return span(DBM_X0, DBM_X1, FRONT_Y + 0.6, FRONT_Y + 2.2, DBM_Z0, DBM_Z0 + dbm_w) + \
        span(DBM_X0 + 1, DBM_X1 - 0.5, FRONT_Y + 2.2, FRONT_Y + 8.5, DBM_Z0 + 1, DBM_Z0 + dbm_w - 1)


def meter_plug():
    """Its plug and the wires' bend, both ways it can leave the board."""
    up = span(DBM_X1 - 9, DBM_X1 - 0.5, FRONT_Y + 8.5, FRONT_Y + dbm_stack, DBM_Z0 + 2, DBM_Z0 + dbm_w - 2)
    side = span(DBM_X1 - 0.6, DBM_X1 + dbm_side, FRONT_Y + 1.5, FRONT_Y + 9.5, DBM_Z0 + 2, DBM_Z0 + dbm_w - 2)
    return up + side


def charge_jack():
    x, z = CHG_POS
    return (cyl_y(x, SL_Y1 - chg_flange[1], z, chg_flange[0], chg_flange[1]) +
            cyl_y(x, SL_Y1 - chg_tail[1], z, chg_tail[0], chg_tail[1]) +
            cyl_y(x, SL_Y1 - 0.5, z, 11.9, back_t + 0.5 + 6.0))


def pi_board():
    board = pi_box(0, pi_w, 0, pi_d, -pi_pcb, 0)
    board = fillet(board.edges().filter_by(Axis.Y), 2.9)
    # What stands off the board's back, within the spacers' 5 mm, clear of
    # the bare ring round each hole.
    under = pi_box(2, pi_w - 2, 2, pi_d - 2, -pi_pcb - pi_under, -pi_pcb)
    for x, z in PI_HOLES:
        under -= cyl_y(x, PI_FRONT - 1, z, 6.6, 8)
    board += under
    for x, z in PI_HOLES:
        board -= cyl_y(x, PI_FRONT - 1, z, 2.7, pi_pcb + 2)
    return board


def pi_ports():
    return (pi_box(71.0, 87.9, 22.5, 35.6, 0, 15.8) + pi_box(71.0, 87.9, 40.5, 53.6, 0, 15.8) +
            pi_box(66.8, 88.0, 2.2, 18.2, 0, 13.9) + pi_box(7.0, 15.4, -1.3, 7.0, -1.0, 3.2) +
            pi_box(22.0, 43.0, -1.7, 6.0, 0, 3.4) + pi_box(7.13, 57.93, 50.0, 55.0, 0, 8.5))


def cooler_body():
    return pi_box(0.6, 64.0, 6.6, 49.0, 0, cooler_h)


def jumpers():
    """The meter's four wires, on the Pi's pins where they come through the
    top of the 4G board."""
    return pi_box(5.5, 34.0, 48.5, 56.5, hat_gap + hat_pcb, hat_gap + hat_pcb + jumper_h)


def pi_low_plugs():
    """The Pi's power and video, and the 4G board's micro-USB over them."""
    return (pi_box(5.0, 17.4, -13.0, -1.3, -2.0, 9.0) + pi_box(18.0, 34.0, -13.0, -1.7, -1.0, 9.0) +
            pi_box(6.0, 18.0, -13.0, -1.5, hat_gap + hat_pcb - 3, hat_gap + hat_pcb + 7))


def pi_usb_plugs():
    # The four USB-A: the heat camera, the screen's touch and the 4G board.
    return pi_box(88.0, 108.0, 21.5, 54.6, -1.0, 17.0)


def hat_body():
    return (pi_box(0, hat_w, 0, pi_d, hat_gap, hat_gap + hat_pcb + hat_parts_h) +
            pi_box(62.8, 65.4, 8.2, 46.7, hat_gap, hat_gap + hat_pcb + 8.5) +
            pi_box(49.7, 56.7, -2.8, 11.6, hat_gap, hat_gap + hat_pcb + 5.0) +
            pi_box(7.13, 57.93, 50.0, 55.0, hat_gap, hat_gap + hat_pcb + hat_pins_h))


def antenna_body():
    x, y0, y1, z0, z1 = ANTENNA
    return span(x - antenna_size[2], x, y0, y1, z0, z1)


def pd_board():
    """52Pi's RPi5 PD Power board on its four pillars: the board, its low
    parts, and the ones that stand taller (the capacitor, the DC jack, the
    two USB-C and the white 4-pin header)."""
    x0, z0 = PD_X0, PD_Z0
    w, h, _ = pd_pcb
    front = PD_Y0
    part = span(x0, x0 + w, front, PD_Y1, z0, z0 + h)
    part += span(x0 + 4, x0 + w - 4, front - pd_parts_h, front, z0 + 4, z0 + h - 4)
    part += cyl_y(x0 + 44.0, front - 10.0, z0 + 38.0, 8.0, 10.0)
    part += span(x0 + w - 12, x0 + w + 1.5, front - 11, front, z0 + 4, z0 + 14)
    part += span(x0 + w - 7.5, x0 + w + 1.0, front - 3.4, front, z0 + pd_in_v - 4.5, z0 + pd_in_v + 4.5)
    part += span(x0 + pd_out_u - 4.5, x0 + pd_out_u + 4.5, front - 3.4, front, z0 - 1.0, z0 + 7.5)
    part += span(x0 + w - 9, x0 + w - 1, front - 8, front, z0 + 30, z0 + 50)
    for px, pz in PD_HOLES:
        part += cyl_y(px, PD_Y1, pz, 5.5, pd_pillar)
    return part


def mount_nut():
    return extrude(Plane.XY.offset(mount_floor) * Pos(*MOUNT_C) * RegularHex(mount_nut_af - 0.4), amount=mount_nut_th)


# ===========================================================================
# THE CABLES. Every connection, routed where it runs: a tube along the path,
# from the plug at one end to the plug at the other. Points are (x, y, z) in
# the box's frame; the routes keep to the gaps the layout leaves for them.
# ===========================================================================

def _usb_port(stack, front):
    """The mouth of one of the Pi's USB-A ports: lower or upper pair, the port
    nearer the board or the one in front of it."""
    z = PI_ZBOT + (29.0 if stack == 'lower' else 47.0)
    y = PI_FRONT - (4.2 if not front else 11.6)
    return (PI_X0 + 88.0, y, z)


def _pin(n):
    """Where a jumper leaves pin n of the 40, on top of the 4G board."""
    col = (n - 1) // 2
    inner = n % 2 == 1
    return (PI_X0 + 8.4 + col * 2.54, PI_FRONT - hat_gap - hat_pcb - 18.0, PI_ZBOT + (51.23 if inner else 53.77))


HAT_USB = (PI_X0 + 11.8, PI_FRONT - hat_gap - hat_pcb - 1.5, PI_ZBOT - 12.0)
HAT_MAIN = (PI_X0 + 24.6, PI_FRONT - hat_gap - hat_pcb - 1.0, PI_ZBOT + 3.6)
PI_USBC = (PI_X0 + 11.2, PI_FRONT + 1.0, PI_ZBOT - 12.0)
PI_HDMI = (PI_X0 + 25.8, PI_FRONT - 1.7, PI_ZBOT - 10.0)
BATT_PORTS = ((BATT_X0 + 18, BATT_Y1 - 26, BATT_Z1 + 8), (BATT_X0 + 34, BATT_Y1 - 26, BATT_Z1 + 8))
TOUCH_X = IN_X0 + 3.5

CABLES = {
    # name: (diameter, kind, points)
    'Cable: heat camera to Pi USB': (4.0, 'data', [
        (EYE[0], PT3_FACE + 3, IN_Z0 + 4), (EYE[0], 19, IN_Z0 + 5), (EYE[0] + 8, 21, 10.6), (106, 21, 10.6),
        (160, 27, 10),
        (178, 46, 30), (178, 50, 56),
        (_usb_port('upper', True)[0] + 14, _usb_port('upper', True)[1], _usb_port('upper', True)[2]),
        _usb_port('upper', True)]),
    'Cable: screen touch to Pi USB': (4.0, 'data', [
        (TOUCH_X, SCREEN_Y1 - 1, SCREEN_Z0 + screen_touch_z), (TOUCH_X, SCREEN_Y1 + 2, SCREEN_Z0 + screen_touch_z),
        (150, SCREEN_Y1 + 2, SCREEN_Z0 + screen_touch_z), (172, 22, 78), (178, 52, 72),
        (_usb_port('upper', False)[0] + 14, _usb_port('upper', False)[1], _usb_port('upper', False)[2]),
        _usb_port('upper', False)]),
    # Off the 4G board's lower edge, along the base behind the mount's nut, and
    # up into the Pi's blue USB 3 port nearer the board.
    'Cable: 4G board to Pi USB': (4.0, 'data', [
        HAT_USB, (HAT_USB[0] + 4, HAT_USB[1] + 1, IN_Z0 + 2.6), (150, 45, IN_Z0 + 2.6), (168, 46, 14), (177, 50, 36),
        (_usb_port('lower', False)[0] + 14, _usb_port('lower', False)[1], 45), _usb_port('lower', False)]),
    'Cable: 4G antenna lead': (1.4, 'antenna', [
        HAT_MAIN, (HAT_MAIN[0], 40, 18), (140, 36, 18),
        (ANTENNA[0] - 2.6, (ANTENNA[1] + ANTENNA[2]) / 2, ANTENNA[3] + 4)]),
    'Cable: back CHARGE port to battery': (4.5, 'power', [
        (CHG_POS[0], SL_Y1 - chg_tail[1], CHG_POS[1]), (CHG_POS[0], SL_Y1 - chg_tail[1] - 5, CHG_POS[1]),
        (CHG_POS[0] - 8, 34, CHG_POS[1] + 7), (BATT_PORTS[1][0] + 5, BATT_PORTS[1][1], 160), BATT_PORTS[1]]),
    # Up out of the battery, along the top, down the right side, and into the
    # power board's input from the right.
    'Cable: battery to PD board': (4.5, 'power', [
        BATT_PORTS[0], (BATT_PORTS[0][0], BATT_PORTS[0][1], 158), (40, 28, 165), (164, 28, 165),
        (177, 36, 150), (177, PD_IN[1], 114), (PD_IN[0] + 14, PD_IN[1], PD_IN[2]), PD_IN]),
    # Right-angle plugs at both ends: off the board's output, left over the
    # top of the Pi, down past the end of the Pi, and under it into its USB-C.
    'Cable: PD board to Pi USB-C': (4.5, 'power', [
        PD_OUT, (PD_OUT[0], PD_OUT[1], PD_OUT[2] - 3.5), (PI_X0 - 1.5, 54, PD_OUT[2] - 3.5),
        (PI_X0 - 2.3, 58, PI_ZBOT + pi_d), (PI_X0 - 2.3, 58, PI_ZBOT), (PI_X0 + 5, 54, 11),
        (PI_USBC[0] - 3, PI_USBC[1] - 3, 9), PI_USBC]),
    'Cable: screen video ribbon to Pi HDMI': (2.0, 'ribbon', [
        (SCREEN_X0 + screen_fpc_x + 4, SCREEN_Y1 + 1, SCREEN_Z0 + 15), (PI_X0 - 2, SCREEN_Y1 + 1.5, SCREEN_Z0 + 15),
        (PI_X0 - 2, 18.6, 46), (PI_X0 - 2, 26, 30), (PI_X0 - 2, 30, 15), (PI_X0 + 4, 50, 14),
        (PI_HDMI[0], 53, PI_HDMI[2] + 2), PI_HDMI]),
    'Cable: sound meter to Pi pins': (3.0, 'i2c', [
        (DBM_X1 - 1, FRONT_Y + 5, MIC[1]), (DBM_X1 + 12, FRONT_Y + 7, MIC[1]), (DBM_X1 + 14, 22, 44),
        (110, 23, 60), (_pin(5)[0], 24, 66), _pin(5)]),
}


def tube(points, d):
    """A cable: straight runs between the points, rounded at every bend."""
    pts = [Vector(*q) for q in points]
    r = d / 2
    out = None
    for a, b in zip(pts, pts[1:]):
        v = b - a
        if v.length < 0.01:
            continue
        seg = Location(Plane(origin=a, z_dir=v)) * Cylinder(r, v.length, align=(Align.CENTER, Align.CENTER, Align.MIN))
        out = seg if out is None else out + seg
    for q in pts[1:-1]:
        out += Pos(q) * Sphere(r)
    return out


def cable_part(name):
    d, _, points = CABLES[name]
    return tube(points, d)


def hard_parts(sl, back):
    """Everything solid a cable or the stand's screw must not pass through."""
    return {'body': sl, 'back': back, 'screen': screen_body(), 'screen clamps': screen_clamps(),
            'battery': battery_body(), 'Pi': pi_board() + pi_ports(), 'cooler': cooler_body(),
            '4G board': hat_body(), '4G antenna': antenna_body(), 'heat camera': camera_body(), 'sound meter': meter_body(), 'PD board': pd_board(),
            'charging port': charge_jack(), 'mount nut': mount_nut()}


def screw_report(hard):
    """The stand's screw must reach through the whole nut, and what sticks
    out above the nut must touch nothing: no part, no cable. The arm's
    short screw must take at least four of the nut's threads (1.27 mm each),
    which holds a 1.4 kg box many times over."""
    nut_top = mount_floor + mount_nut_th
    tip = -stand_seat + stand_screw_len
    if tip < nut_top - 0.01:
        return [f'the stand screw stops {nut_top - tip:.1f} mm short of the top of the nut']
    if arm_screw - mount_floor < 4 * 1.27:
        return [f'the arm\'s {arm_screw} mm screw takes only {arm_screw - mount_floor:.1f} mm of the nut']
    above = cyl_z(MOUNT_C[0], MOUNT_C[1], nut_top + 0.01, 6.35, tip - nut_top)
    found = []
    others = dict(hard)
    others.update({n: cable_part(n) for n in CABLES})
    for name, part in others.items():
        common = above & part
        if common and sum(s.volume for s in common.solids()) > 0.01:
            found.append(f'the stand screw\'s tip touches {name}')
    return found


def cable_report(hard):
    """Cables are flexible, so they may touch each other and the room left for
    plugs, but not pass through anything solid. Each is checked without its
    last 5 mm at either end, where it is plugged in."""
    found = []
    for name, (d, _, points) in CABLES.items():
        pts = [Vector(*q) for q in points]
        a, b = pts[0], pts[-1]
        pts[0] = a + (pts[1] - a).normalized() * min(5.0, (pts[1] - a).length * 0.5)
        pts[-1] = b + (pts[-2] - b).normalized() * min(5.0, (pts[-2] - b).length * 0.5)
        body = tube([(q.X, q.Y, q.Z) for q in pts], d * 0.9)
        for hname, h in hard.items():
            common = body & h
            vol = sum(s.volume for s in common.solids()) if common else 0.0
            if vol > 0.05:
                found.append((name, hname, vol, common.bounding_box()))
    return found


# ===========================================================================
# THE STAND, in the box's frame: the box leans back `tilt` degrees on it.
# Drawn on the table first, a wedge under the box's base, and then carried
# into the box's frame so it travels with the box in the assembly.
# ===========================================================================

def stand_world_lift():
    """How high the box's front bottom edge sits on the stand."""
    return stand_back + BOX_D * math.sin(math.radians(tilt))


def box_to_world():
    """The box's frame to the table's, sitting on its stand."""
    return Pos(0, 0, stand_world_lift()) * Rot(-tilt, 0, 0)


def stand():
    t_ = math.radians(tilt)
    h = stand_world_lift()
    depth = BOX_D * math.cos(t_)
    x0 = (BOX_W - stand_w) / 2
    # On the table: a block, then the slope the box's base rests on cut off
    # its top, then its edges rounded.
    block = span(x0, x0 + stand_w, stand_inset, depth + 4.0, 0, h + 2)
    slope = Pos(0, 0, h) * Rot(-tilt, 0, 0) * span(-10, BOX_W + 10, -20, BOX_D + 40, 0, 40)
    part = block - slope
    vertical = [e for e in part.edges() if e.geom_type.name == 'LINE' and abs(e.tangent_at(0.5).Z) > 0.99]
    part = fillet(vertical, 8.0)
    # The screw's way up, drawn in the box's frame so it is square to the
    # box's base and lines up with the nut: a clearance hole, and a pocket
    # from underneath wide enough for a thumbscrew's head.
    x, y = MOUNT_C
    return part - box_to_world() * (cyl_z(x, y, -60, 6.8, 70) + cyl_z(x, y, -80, 20.0, 80 - stand_seat))


def stand_to_print():
    """The stand turned over, its slope on the bed, so the screw's pocket
    opens upward and nothing in it hangs in the air."""
    return Rot(180, 0, 0) * stand_in_box_frame()


def stand_screw():
    """The 1/4"-20 x 5/8" screw up through the stand into the mount nut, in the box's frame."""
    x, y = MOUNT_C
    return cyl_z(x, y, -stand_seat - 6.35, 9.5, 6.35) + cyl_z(x, y, -stand_seat, 6.35, stand_screw_len)


def _arm_parts():
    """The CAMVATE arm on the wall, holding the box by the nut in its base,
    the box tilted down `arm_tilt` at the door. In the box's frame: what
    holds the box (screw, wheel, stem, ball) is square to its base; the
    head's body, the post, the foot and the wall are turned back by the tilt
    about the ball, so that once the box is tilted they stand square to the
    floor and the post sticks straight out of the wall."""
    x, y = MOUNT_C
    wheel_d, wheel_t = arm_wheel
    bz = -(wheel_t + 15.7)                          # the ball's centre
    steel = cyl_z(x, y, 0, 6.35, arm_screw) + cyl_z(x, y, bz, 6.0, -bz - wheel_t + 0.5)
    wheel = cyl_z(x, y, -wheel_t, wheel_d, wheel_t)
    for i in range(36):                             # the knurling
        a = math.radians(i * 10)
        wheel -= cyl_z(x + wheel_d / 2 * math.cos(a), y + wheel_d / 2 * math.sin(a), -wheel_t - 0.1, 1.2, wheel_t + 0.2)
    ball = Pos(x, y, bz) * Sphere(arm_ball)
    # Level, back toward the wall: the head's collar and body (with the slot
    # the stem tilts up through), the wing knob, the post, the oval foot.
    hd, hl = arm_head
    post_d, post_l = arm_post
    head = cyl_y(x, y - 3.2, bz, 17.7, 3.4) + cyl_y(x, y + 0.2, bz, hd, hl)
    head -= Pos(x, y + 2.0, bz + hd / 2) * Box(7.0, 14.0, hd)
    knob = cyl_x(x + hd / 2 - 0.5, y + 12.0, bz, 5.0, 4.5) + Pos(x + hd / 2 + 9.5, y + 12.0, bz) * Box(11.0, 7.0, 23.0)
    post = cyl_y(x, y + 0.2 + hl - 0.5, bz, post_d, post_l + 1.0)
    foot_y = y + 0.2 + hl + post_l
    foot_plane = Plane(origin=(x, foot_y, bz), x_dir=(0, 0, 1), z_dir=(0, 1, 0))
    foot = extrude(foot_plane * SlotOverall(arm_foot[0], arm_foot[1]), amount=arm_foot[2])
    for s in (-1, 1):
        foot -= cyl_y(x, foot_y - 0.1, bz + s * 19.0, 4.5, arm_foot[2] + 0.2)
    wall_y = foot_y + arm_foot[2]
    wall = span(-60, BOX_W + 60, wall_y, wall_y + 14, -150, BOX_H + 90)
    turn = Pos(x, y, bz) * Rot(-arm_tilt, 0, 0) * Pos(-x, -y, -bz)
    level = turn * (head + knob + post + foot)
    return {'black': wheel + ball + level, 'level': level, 'steel': steel, 'wall': turn * wall}


def camera_arm():
    return _arm_parts()['black']


def camera_arm_steel():
    return _arm_parts()['steel']


def wall_part():
    return _arm_parts()['wall']


def eye_sight():
    """The heat camera's view, its 71 degree diagonal as a cone, 3 m of it."""
    sk = Plane(origin=(EYE[0], LENS_Y, EYE[1]), x_dir=(1, 0, 0), z_dir=(0, -1, 0)) * Circle(lepton_lens / 2)
    return extrude(sk, amount=3000, taper=-lepton_half)


def sight_report(sl, back, pill):
    """Nothing may stand in the heat camera's view: not the box, not the pill,
    even held a millimetre off the front by tape, not the stand, not the arm
    or the wall."""
    arm = _arm_parts()
    view = eye_sight()
    found = []
    for name, part in (('body', sl), ('back', back), ('sensor pill', pill), ('pill on tape', Pos(0, -1.0, 0) * pill),
                       ('stand', stand_in_box_frame()), ('arm', arm['black']), ('wall', arm['wall'])):
        if volume(view & part) > 0.01:
            found.append(f'the {name} is in the heat camera\'s view')
    return found


def assembly_report(sl):
    """The screen must go straight in from behind, and the battery after it:
    each is swept along its way in and must touch nothing. Then a screwdriver
    down to every screw inside the body."""
    found = []
    c = 0.3
    path = span(SCREEN_X0 - c, SCREEN_X0 + screen_outer_w + c, PCB_Y1 + 0.1, SL_Y1 + 5,
                SCREEN_Z0 - c, SCREEN_Z0 + screen_outer_h + c)
    if volume(path & sl) > 0.01:
        found.append('the screen cannot go straight in: the body is in its way')
    if volume(span(BATT_X0, BATT_X1, LAY_Y0, SL_Y1 + 5, BATT_Z0, BATT_Z1) & sl) > 0.01:
        found.append('the battery cannot go straight in: the body is in its way')
    for what, holes, y in (('a screen clamp', CLAMPS, PCB_Y1 + clamp_t), ('the heat camera', PT3_HOLES, PT3_FACE + 1.6)):
        for x, z in holes:
            if volume(cyl_y(x, y + 0.1, z, 4.5, SL_Y1 + 20 - y) & sl) > 0.01:
                found.append(f'no way for a screwdriver to {what}\'s screw at x {x:.0f}, z {z:.0f}')
    return found


def arm_report(sl, back):
    """On the wall, tilted down at the door, the box must clear the arm's
    head, its post and the wall."""
    parts = _arm_parts()
    found = []
    for aname in ('level', 'wall'):
        for bname, b in (('sleeve', sl), ('back sheet', back)):
            common = parts[aname] & b
            if common and sum(s.volume for s in common.solids()) > 0.01:
                found.append(f'on the wall, the arm\'s {aname} part touches the {bname}')
    return found


def arm_world_lift():
    """How far the box is lifted so the wall's foot stands on the floor."""
    return -(Rot(arm_tilt, 0, 0) * wall_part()).bounding_box().min.Z


def stand_in_box_frame():
    return box_to_world().inverse() * stand()


# ===========================================================================
# THE CHECKS: what prints, and every pair of parts that must not overlap.
# ===========================================================================

def printed_parts(sl, pill, back):
    """Every printed part, turned the way it prints, standing on z = 0."""
    def down(p):
        return Pos(0, 0, -p.bounding_box().min.Z) * p
    return {
        'body': down(Rot(90, 0, 0) * sl),
        'back': down(Rot(-90, 0, 0) * back),
        'sensor_pill': down(Rot(90, 0, 0) * pill),
        'stand': down(stand_to_print()),
        'screen_clamp': down(Rot(90, 0, 0) * clamp_part()),
        'logo_inlay': down(Rot(90, 0, 0) * logo_inlay()),
    }


# The widest flat ceiling each part may have: small ones a printer bridges by
# itself. All that is left: the pressed-in letters, the nut's pocket, the
# grille's dots and the skins over the back's screw holes.
BRIDGES = {'body': 7.0, 'back': 7.0, 'sensor_pill': 2.0, 'stand': 1.0, 'screen_clamp': 1.0, 'logo_inlay': 1.0}


def overhang_report(parts):
    """Every part must print with no supports. On the part's own mesh, in the
    direction it prints, every facet that faces down and leans out further
    than 45 degrees is collected, joined into patches with its neighbours,
    and each patch must be a bridge: no wider than BRIDGES allows, its width
    taken as 4 x area / outline, which is a disc's or a square's own width
    and up to twice a strip's."""
    found = []
    limit = math.cos(math.radians(43.0))        # 45 degrees, and the mesh's own rounding
    for name, part in parts.items():
        verts, tris = part.tessellate(0.02, 0.15)
        pts = [(round(v.X, 3), round(v.Y, 3), round(v.Z, 3)) for v in verts]
        bad = []
        for a, b, c in tris:
            p, q, r = pts[a], pts[b], pts[c]
            u = [q[i] - p[i] for i in range(3)]
            v = [r[i] - p[i] for i in range(3)]
            n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
            size = math.sqrt(sum(k * k for k in n))
            if size > 1e-9 and n[2] / size < -limit and max(p[2], q[2], r[2]) > 0.05:
                bad.append((p, q, r))
        group, owner = list(range(len(bad))), {}

        def root(i):
            while group[i] != i:
                group[i] = group[group[i]]
                i = group[i]
            return i
        for i, t in enumerate(bad):
            for p in t:
                if p in owner:
                    group[root(i)] = root(owner[p])
                else:
                    owner[p] = i
        patches = {}
        for i, t in enumerate(bad):
            patches.setdefault(root(i), []).extend(t)
        for patch in patches.values():
            low = [min(p[k] for p in patch) for k in range(3)]
            size = [max(p[k] for p in patch) - low[k] for k in range(3)]
            area, rim = 0.0, {}
            for p, q, r in zip(patch[::3], patch[1::3], patch[2::3]):
                area += abs((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2
                for edge in ((p, q), (q, r), (r, p)):
                    edge = tuple(sorted(edge))
                    rim[edge] = rim.get(edge, 0) + 1
            outline = sum(math.dist(*edge) for edge, n in rim.items() if n == 1)
            wide = 4 * area / outline if outline else 0.0
            if wide > BRIDGES[name]:
                found.append(f'{name}: an overhang {wide:.1f} mm wide, {size[0]:.1f} x {size[1]:.1f} mm at '
                             f'({low[0]:.1f}, {low[1]:.1f}), {low[2]:.1f} mm up')
    return found


INSIDE = {
    'screen': screen_body, 'screen clamps': screen_clamps, 'battery': battery_body, 'battery plugs': battery_plugs,
    'Pi': lambda: pi_board() + pi_ports(), 'cooler': cooler_body, 'jumpers': jumpers,
    'Pi lower plugs': pi_low_plugs, 'Pi USB plugs': pi_usb_plugs,
    'heat camera': camera_body, 'heat camera plug': camera_plug, 'sound meter': meter_body,
    'sound meter plug': meter_plug, 'PD board': pd_board, 'charging port': charge_jack, 'mount nut': mount_nut,
    'touch plug': touch_plug, 'touch cable': touch_cable, 'video ribbon': video_ribbon,
    '4G board': hat_body, '4G antenna': antenna_body,
}
# What each part is meant to touch: what it is fixed to or plugged into.
ALLOWED = {
    frozenset(p) for p in [
        ('heat camera', 'heat camera plug'), ('sound meter', 'sound meter plug'),
        ('Pi', 'cooler'), ('Pi', 'jumpers'), ('Pi', 'Pi lower plugs'), ('Pi', 'Pi USB plugs'),
        ('battery', 'battery plugs'), ('screen', 'touch plug'), ('screen', 'video ribbon'),
        ('screen', 'touch cable'), ('touch plug', 'touch cable'),
        ('4G board', 'jumpers'), ('4G board', 'cooler'), ('4G board', 'Pi lower plugs'),
    ]
}


def clash_report(sl, pill, back):
    parts = {'body': sl, 'sensor pill': pill, 'back': back}
    parts.update({k: f() for k, f in INSIDE.items()})
    names = list(parts)
    found = []
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            if frozenset((a, b)) in ALLOWED:
                continue
            common = parts[a] & parts[b]
            vol = volume(common)
            if vol > 0.01:
                found.append((a, b, vol, common.bounding_box()))
    return found


# ===========================================================================
# THE ASSEMBLY, named and coloured, for the STEP file and the pictures.
# ===========================================================================

NAVY = Color(15 / 255, 23 / 255, 42 / 255)        # the brand's --navy, #0f172a
CREAM = Color(244 / 255, 239 / 255, 227 / 255)    # the brand's --cream, #f4efe3
CABLE_COLOURS = {'data': Color(0.84, 0.85, 0.87), 'power': Color(0.88, 0.48, 0.25),
                 'ribbon': Color(0.79, 0.64, 0.15), 'i2c': Color(0.23, 0.51, 0.96), 'antenna': Color(0.6, 0.62, 0.66)}


def labelled(shape, label, color):
    shape.label = label
    shape.color = color
    return shape


def brass_inserts():
    """The four inserts, melted into the back's posts."""
    parts = [cyl_y(x, SL_Y1 - 4.0, z, insert_dia, 4.0) for x, z in BACK_HOLES]
    return sum(parts[1:], parts[0])


def assembly(sl, pill, back):
    clamps = [clamp_part(x, z, PCB_Y1, 1 if x < BOX_W / 2 else -1) for x, z in CLAMPS]
    parts = [
        labelled(sl, 'Body (printed, navy)', NAVY),
        labelled(pill, 'Sensor pill (printed, cream)', CREAM),
        labelled(logo_inlay(), 'Flux wordmark (cream)', CREAM),
        labelled(back, 'Back (printed, navy)', NAVY),
        labelled(screen_body(), '7 inch touchscreen', Color(0.02, 0.03, 0.05)),
        labelled(sum(clamps[1:], clamps[0]), 'Screen clamps (printed, 4)', CREAM),
        labelled(battery_body(), 'Anker A1336 battery', Color(0.85, 0.45, 0.1)),
        labelled(pi_board(), 'Raspberry Pi 5', Color(0.1, 0.45, 0.25)),
        labelled(pi_ports(), 'Pi 5 ports', Color(0.75, 0.75, 0.78)),
        labelled(cooler_body(), 'Active Cooler', Color(0.3, 0.3, 0.32)),
        labelled(hat_body(), 'SIM7600G-H 4G HAT', Color(0.15, 0.3, 0.6)),
        labelled(antenna_body(), '4G antenna strip', Color(0.6, 0.62, 0.66)),
        labelled(camera_body(), 'PureThermal 3 + Lepton 3.5', Color(0.6, 0.1, 0.15)),
        labelled(meter_body(), 'Decibel meter', Color(0.1, 0.55, 0.55)),
        labelled(pd_board(), 'RPi5 PD Power board (52Pi)', Color(0.08, 0.08, 0.09)),
        labelled(charge_jack(), 'CHARGE port', Color(0.85, 0.85, 0.85)),
        labelled(mount_nut(), '1/4-20 mount nut', Color(0.7, 0.7, 0.72)),
        labelled(brass_inserts(), 'Brass M3 inserts (4)', Color(0.85, 0.66, 0.25)),
        labelled(stand_in_box_frame(), 'Stand (printed, cream)', CREAM),
        labelled(stand_screw(), 'Stand screw (1/4-20 x 5/8)', Color(0.66, 0.67, 0.7)),
        labelled(camera_arm(), 'CAMVATE wall arm (24007)', Color(0.07, 0.07, 0.08)),
        labelled(camera_arm_steel(), 'Arm screw and stem', Color(0.75, 0.76, 0.78)),
        labelled(wall_part(), 'Wall (for scale)', Color(0.92, 0.91, 0.89)),
    ] + [labelled(cable_part(n), n, CABLE_COLOURS[CABLES[n][1]]) for n in CABLES]
    return Compound(children=parts, label='Flux')


# ===========================================================================

def check():
    """Build the box and run every check on it, all of them even when one
    fails, and stop if any did. Returns the body, the pill and the back."""
    print(f'box {BOX_W:.1f} x {BOX_H:.1f} x {BOX_D:.1f} mm')
    sl, pill, back = sleeve(), sensor_pill(), back_sheet()
    bad = []
    for name, part in (('body', sl), ('sensor pill', pill), ('back', back), ('stand', stand()), ('clamp', clamp_part())):
        if len(part.solids()) != 1 or not part.is_valid:
            bad.append(f'{name} is not one valid solid ({len(part.solids())} solids, valid {part.is_valid})')
            print('FAIL  ' + bad[-1])

    def where(bb):
        return f'at x {bb.min.X:.1f}..{bb.max.X:.1f} y {bb.min.Y:.1f}..{bb.max.Y:.1f} z {bb.min.Z:.1f}..{bb.max.Z:.1f}'
    hard = hard_parts(sl, back)
    for title, problems in (
            ('clash: nothing inside overlaps anything',
             [f'{a} x {b}: {v:.2f} mm3 {where(bb)}' for a, b, v, bb in clash_report(sl, pill, back)]),
            ('cables: every cable clears every part',
             [f'{a} through {b}: {v:.2f} mm3 {where(bb)}' for a, b, v, bb in cable_report(hard)]),
            ('assembly: the screen and the battery go straight in, and a screwdriver reaches every screw',
             assembly_report(sl)),
            ('stand: the screw takes the whole nut and touches nothing past it', screw_report(hard)),
            ('wall: tilted down on the arm, the box clears the arm and the wall', arm_report(sl, back)),
            ('view: nothing stands in the heat camera\'s view, on a table or on the wall', sight_report(sl, back, pill)),
            ('print: no part needs supports', overhang_report(printed_parts(sl, pill, back)))):
        print(('ok    ' if not problems else 'FAIL  ') + title)
        for p in problems:
            print('        ' + p)
        bad += problems
    if bad:
        sys.exit(f'{len(bad)} problem(s)')
    return sl, pill, back


def main():
    argparse.ArgumentParser(description=__doc__.splitlines()[0]).parse_args()
    check()


if __name__ == '__main__':
    main()
