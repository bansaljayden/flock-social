# Flux: what it is, and every part in it

Flux is the venue sensor behind Flock's Live Occupancy card. It watches one
room and reports two numbers: **how many people are in it** and **how loud it
is**. It keeps no pictures and no sound. The heat camera sees heat, not
faces; the sound meter turns sound into a decibel figure on its own chip. Only
counts and levels ever leave the box.

This page names every part, says what it does, where it sits, and what it
plugs into. The case is drawn in `enclosure/`, and `enclosure/README.md` is
its build sheet, with a picture for every assembly step.

## The box

One unit, 188 x 175 x 74 mm, the width of its seven inch screen: a navy
body with cream accents.

- **The front** is the screen, behind a thin navy lip that shows only its
  picture and its own slim black border. Under it a cream pill holds the heat
  camera's eye on the left and the sound meter's grille on the right, and
  under that the Flux wordmark in cream.
- **Inside**, behind the screen, the battery stands at the left. The Pi sits at
  the right with the 4G board on top of it and the power board above it.
- **The back** carries the Pi and one opening, CHARGE.

It leans back on a cream stand, like a desk display. It can also go on a wall,
on the CAMVATE arm, by the nut in its base.

## What it does, step by step

1. **The thermal camera** sends a 160 x 120 heat picture to the Pi nine times a
   second over USB.
2. **Owl**, the people-counting model in `models/people.onnx`, finds the people
   in that picture and counts them. The picture is then thrown away.
3. **The sound meter** measures the room's loudness in decibels, and the Pi
   reads that one number twice a second.
4. **The Pi** (`main.py`) puts them together, shows them on the screen, and
   every 30 seconds sends the count and the loudness to Flock over Wi-Fi or 4G.

## Every part, named

| Part | What it does in Flux | Where it sits | Plugs into |
|---|---|---|---|
| **Raspberry Pi 5 (8 GB)** | The computer: reads the sensors, runs Owl, draws the screen, sends the readings | On the back, right | Power from the PD Power board; everything else plugs into it |
| **Raspberry Pi Active Cooler** | Keeps the Pi cool while Owl runs nonstop | On the Pi, under the 4G board | The Pi's FAN socket |
| **microSD card** | Holds Raspberry Pi OS and the Flux software | The Pi's card slot | |
| **Waveshare SIM7600G-H 4G HAT** | Gets Flux online where there is no Wi-Fi | On the Pi's 40 pins, 18 mm up on standoffs over the cooler | Its USB port to a Pi USB port |
| **4G antenna** (stick-on strip, 95 x 14 mm) | The 4G board's signal | Stuck on end inside the side wall by the sound meter | The 4G board's MAIN connector |
| **SIM card** | The data plan | The holder underneath the 4G board: put it in before stacking | |
| **7 inch 1024 x 600 HDMI touchscreen** | Shows the live count, the loudness and the heat view; tap a card to open it | The front | Video ribbon to the Pi; touch USB to the Pi |
| **Anker Prime 20K 200W power bank (A1336)** | Runs Flux with no wall plug | Standing on its end, left | USB-C to the PD Power board; charges through the back |
| **52Pi RPi5 PD Power board (EP-0225)** | Lets the battery run everything: asks it for 15 V and gives the Pi the 5 V at 5 A it wants, so the camera, the screen and the 4G board never run short. AlwaysON makes Flux start whenever the battery is on | On the back, over the Pi, on four 18 mm brass pillars | Battery into its INPUT, its OUTPUT to the Pi's USB-C |
| **FLIR Lepton 3.5 on a GroupGets PureThermal 3** | The thermal camera: Owl counts people in what it sees | Behind the eye in the pill | USB-C to the Pi |
| **PCB Artists I2C Decibel Meter PRO** | Measures loudness in real decibels; no audio ever reaches the Pi | Behind the grille in the pill, in its frame | Pi pins 1, 3, 5 and 6 (5-pin lead, INT left empty) |
| **CHARGE port** (Adafruit #6069) | Charges the battery without opening the box | Back | The battery's other USB-C |

The meter answers at 0x48: `i2cdetect -y 1` on the Pi shows it.

## The cables

| Cable | From | To |
|---|---|---|
| **Camera** | PureThermal 3 (right-angle USB-C) | Pi USB |
| **Touch** | Screen's "5V+Touch" micro-USB (right-angle) | Pi USB |
| **Video** | Screen's flat HDMI ribbon socket | Pi micro HDMI 0, through a ribbon adapter |
| **4G** | 4G board's "USB" micro-USB (right-angle) | Pi USB |
| **Power** | Battery | PD Power board, then the Pi's USB-C |
| **Charging** | Back's CHARGE port | Battery |
| **Sound** | The meter's five-pin plug | Pi pins 1, 3, 5 and 6 |

## The Pi's pins this build uses

All reached through the 4G board, whose pins carry the Pi's straight through.

| Pin | Name | Goes to |
|---|---|---|
| 1 | 3V3 | The meter's 3V3 |
| 3 | SDA (GPIO 2) | The meter's SDA |
| 5 | SCL (GPIO 3) | The meter's SCL |
| 6 | GND | The meter's GND |

Never put the meter on a 5 V pin; it is a 3.3 V part.

## The settings that go with this box

In `/etc/flock-sensor/flock_sensor.env`:

```
DOOR_SENSOR=off
NOISE_SENSOR=auto
```

and `THERMAL_UPSIDE_DOWN=1` if the heat view on the screen comes out upside
down, which depends on which way up the camera's board ended up.

## The case parts

All of it is 3D printed. **Navy:** the body, with every post, pocket and frame
built in, and the back. **Cream:** the sensor pill, the stand, the screen's
four clamps, and the wordmark on a two-colour printer (or a cream paint pen in
its pocket).

## The small parts, and what each is for

| Part | For |
|---|---|
| Brass M3 heat-set inserts | Melted into the body's four corner posts with the soldering iron, so the back's screws grip metal |
| CAMVATE wall arm (pair, 24007) | A ball head on a post, 120 mm tall. Screws to the wall, post level, head tipped up; Flux sits on it by the nut in its base |
| 1/4"-20 hex nut | In the base, 1 mm above its outside, so the arm's short screw (or the stand's) takes all of it |
| Thin double-sided tape | Holds the sensor pill on the front, so no screw shows |
| Double-sided foam tape | Holds the sound meter in its frame and seals it to the grille, so it hears the room and not the inside of the box |
