// Owl as a technical drawing, for /ai beside Owl's words (his ask, 2026-11-29:
// "add the owl graphic here in this space, the neural network one"), drawn the
// way StarlingGraphic.js draws Starling: one thermal frame stands at the left,
// Owl's layers shrink as the frame becomes features, and the room comes out
// with a point on each person; a warm thing that is not a person (a hot mug)
// is named and not counted.
//
// The frame is drawn, not recorded: three warm people and a hot mug in a cool
// room, at the camera's 4:3 shape. Isometric projection from world
// coordinates (x to the lower right, y to the lower left, z up), the same
// camera as Starling's. The heat colours are set here, cell by cell; every
// other colour comes from the page's tokens through the .og-* classes in
// AiPage.css, which are drawn for the navy band. Nothing here moves.

const K = 30;
const CX = 0.8660254 * K;
const SY = 0.5 * K;

const iso = (x, y, z = 0) => [(x - y) * CX, (x + y) * SY - z * K];
const pts = (list) => list.map(([x, y, z]) => iso(x, y, z).map((v) => v.toFixed(1)).join(',')).join(' ');

function boxFaces(x0, y0, z0, x1, y1, z1) {
  return {
    left: pts([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]),
    right: pts([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]),
    top: pts([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]),
  };
}

function Box({ from, to, tone }) {
  const f = boxFaces(...from, ...to);
  return (
    <g className={`og-box og-${tone}`}>
      <polygon className="og-f-left" points={f.left} />
      <polygon className="og-f-right" points={f.right} />
      <polygon className="og-f-top" points={f.top} />
    </g>
  );
}

// ---- the thermal frame -----------------------------------------------------

const FX = -1.7;              // the frame stands back from the layers, so its people show
const FW = 4.8;               // along y
const FH = 3.6;               // up z: 4:3, as the camera's 160 x 120
const BASE = 0.12;
const COLS = 32;
const ROWS = 24;
// u runs along y (right to left on screen), v from the top down.
const PEOPLE = [{ u: 0.32, v: 0.56 }, { u: 0.56, v: 0.5 }, { u: 0.8, v: 0.6 }];
const MUG = { u: 0.94, v: 0.84 };
const HEAT = ['rgb(27,12,65)', 'rgb(59,15,112)', 'rgb(100,26,128)', 'rgb(140,41,129)', 'rgb(183,55,121)',
  'rgb(222,73,104)', 'rgb(247,112,92)', 'rgb(254,159,109)', 'rgb(254,207,146)', 'rgb(252,253,191)'];

function heat(u, v) {
  let h = 0.12 + 0.05 * Math.sin(u * 23 + v * 7) * Math.cos(v * 17);
  for (const p of PEOPLE) {
    const body = Math.exp(-(((u - p.u) / 0.055) ** 2 + ((v - p.v - 0.08) / 0.16) ** 2) / 2);
    const head = Math.exp(-(((u - p.u) / 0.04) ** 2 + ((v - p.v + 0.17) / 0.05) ** 2) / 2);
    h = Math.max(h, 0.85 * body, 0.97 * head);
  }
  h = Math.max(h, 0.75 * Math.exp(-(((u - MUG.u) / 0.025) ** 2 + ((v - MUG.v) / 0.03) ** 2) / 2));
  return Math.min(0.999, h);
}

const CELLS = (() => {
  const out = [];
  for (let i = 0; i < COLS; i += 1) {
    for (let j = 0; j < ROWS; j += 1) {
      const y0 = (i / COLS) * FW;
      const y1 = ((i + 1) / COLS) * FW;
      const z1 = BASE + FH - (j / ROWS) * FH;
      const z0 = BASE + FH - ((j + 1) / ROWS) * FH;
      const c = HEAT[Math.floor(heat((i + 0.5) / COLS, (j + 0.5) / ROWS) * HEAT.length)];
      out.push({ key: `${i}-${j}`, points: pts([[FX, y0, z0], [FX, y1, z0], [FX, y1, z1], [FX, y0, z1]]), c });
    }
  }
  return out;
})();

// ---- Owl's layers ----------------------------------------------------------

const CY = FW / 2;
const CZ = 1.95;
const D = 0.14;
const LAYERS = [
  { x: 1.9, w: 2.0, h: 3.0 },
  { x: 2.95, w: 1.65, h: 2.5 },
  { x: 4.0, w: 1.3, h: 2.0 },
  { x: 5.05, w: 0.95, h: 1.5 },
  { x: 6.1, w: 0.65, h: 1.0 },
];

function Layer({ x, w, h }) {
  const y0 = CY - w;
  const y1 = CY + w;
  const z0 = CZ - h / 2;
  const z1 = CZ + h / 2;
  const x1 = x + D;
  const n = Math.max(3, Math.round(w * 2.4));
  const m = Math.max(3, Math.round(h * 1.8));
  const lines = [];
  for (let i = 1; i < n; i += 1) {
    const y = y0 + ((y1 - y0) * i) / n;
    lines.push([iso(x1, y, z0), iso(x1, y, z1)]);
  }
  for (let j = 1; j < m; j += 1) {
    const z = z0 + ((z1 - z0) * j) / m;
    lines.push([iso(x1, y0, z), iso(x1, y1, z)]);
  }
  return (
    <g>
      <Box from={[x, y0, z0]} to={[x1, y1, z1]} tone="layer" />
      {lines.map(([a, b], k) => <line key={k} className="og-cell" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)}
    </g>
  );
}

// ---- the room that comes out -----------------------------------------------

const ROOM = { x0: 7.7, x1: 11.0, y0: 0.6, y1: 4.2, z: 0.16 };
const spot = ({ u, v }) => ({ x: ROOM.x0 + 0.7 + v * 2.2, y: ROOM.y0 + u * (ROOM.y1 - ROOM.y0) });
const SPOTS = PEOPLE.map(spot).sort((a, b) => (a.x + a.y) - (b.x + b.y));
const MUG_AT = spot(MUG);

function Person({ x, y }) {
  const r = 0.26;
  const h = 0.85;
  const z = ROOM.z;
  const ring = Array.from({ length: 32 }, (_, a) => {
    const t = (a / 32) * Math.PI * 2;
    return [x + r * Math.cos(t), y + r * Math.sin(t)];
  });
  const front = ring.filter(([px, py]) => px + py >= x + y - 1e-9).sort((a, b) => (a[0] - a[1]) - (b[0] - b[1]));
  const side = [...front.map(([px, py]) => [px, py, z]), ...front.slice().reverse().map(([px, py]) => [px, py, z + h])];
  const [tx, ty] = iso(x, y, z + h);
  return (
    <g>
      <polygon className="og-p-side" points={pts(side)} />
      <polygon className="og-p-top" points={pts(ring.map(([px, py]) => [px, py, z + h]))} />
      <circle className="og-peak" cx={tx} cy={ty} r="4.5" />
    </g>
  );
}

function Arrow({ from, to }) {
  return <line className="og-flow" x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} markerEnd="url(#og-head)" />;
}

// ---- the frame of the drawing ----------------------------------------------

const FLOOR = { x0: -2.7, x1: 11.8, y0: -0.6, y1: 5.6 };
const FLOOR_AT = [[FLOOR.x0, FLOOR.y0, 0], [FLOOR.x1, FLOOR.y0, 0], [FLOOR.x1, FLOOR.y1, 0], [FLOOR.x0, FLOOR.y1, 0]];
const GRID = (() => {
  const lines = [];
  for (let gx = Math.ceil(FLOOR.x0); gx <= FLOOR.x1; gx += 1) lines.push([iso(gx, FLOOR.y0), iso(gx, FLOOR.y1)]);
  for (let gy = Math.ceil(FLOOR.y0); gy <= FLOOR.y1; gy += 1) lines.push([iso(FLOOR.x0, gy), iso(FLOOR.x1, gy)]);
  return lines;
})();

// Labels: the frame's above its top corner, Owl's above its first layer,
// the room's below its front corner.
const FRAME_TOP = iso(FX, 0, FH + BASE);
const FRAME_MID_X = iso(FX, FW / 2, FH)[0];
const LAYER_TOP = iso(LAYERS[0].x + D, CY - LAYERS[0].w, CZ + LAYERS[0].h / 2);
const ROOM_FRONT = iso(ROOM.x1, ROOM.y1, 0);

const VIEW = (() => {
  const c = [...FLOOR_AT.map(([x, y]) => iso(x, y)), FRAME_TOP];
  const xs = c.map((p) => p[0]);
  const ys = c.map((p) => p[1]);
  const left = Math.min(...xs, FRAME_MID_X - 110) - 8;
  const right = Math.max(...xs, LAYER_TOP[0] + 200) + 8;
  const top = Math.min(...ys, FRAME_TOP[1] - 56) - 8;
  const bottom = Math.max(...ys, ROOM_FRONT[1] + 52) + 8;
  return [left, top, right - left, bottom - top].map((v) => Math.round(v)).join(' ');
})();

export default function OwlGraphic() {
  const last = LAYERS[LAYERS.length - 1];
  const mug = iso(MUG_AT.x, MUG_AT.y, ROOM.z);
  return (
    <figure className="ai-figure og">
      <svg className="og-svg" viewBox={VIEW} role="img" aria-labelledby="og-title og-desc">
        <title id="og-title">How Owl counts people</title>
        <desc id="og-desc">
          One thermal frame, 160 by 120 temperatures, goes into Owl, a neural network of
          718,550 weights whose layers shrink the frame into smaller and deeper maps. Out comes
          the room with a point on each of three people; a hot mug is named and not counted.
        </desc>
        <defs>
          <marker id="og-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path className="og-head" d="M0,0 L10,5 L0,10 Z" />
          </marker>
        </defs>

        <polygon className="og-floor" points={pts(FLOOR_AT)} />
        {GRID.map(([a, b], n) => <line key={`g${n}`} className="og-grid" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />)}

        <Box from={[FX - 0.25, -0.12, 0]} to={[FX + 0.1, FW + 0.12, BASE]} tone="base" />
        {CELLS.map((c) => <polygon key={c.key} points={c.points} fill={c.c} stroke={c.c} strokeWidth="0.6" />)}
        <polygon className="og-frame" points={pts([[FX, 0, BASE], [FX, FW, BASE], [FX, FW, FH + BASE], [FX, 0, FH + BASE]])} />

        <Arrow from={iso(FX + 0.15, CY, CZ)} to={iso(LAYERS[0].x - 0.08, CY, CZ)} />
        {LAYERS.map((l, i) => (
          <g key={l.x}>
            <Layer {...l} />
            {LAYERS[i + 1] ? <Arrow from={iso(l.x + D + 0.08, CY, CZ)} to={iso(LAYERS[i + 1].x - 0.08, CY, CZ)} /> : null}
          </g>
        ))}
        <Arrow from={iso(last.x + D + 0.12, CY, CZ - 0.3)} to={iso(ROOM.x0 + 0.35, CY, ROOM.z + 0.5)} />

        <Box from={[ROOM.x0, ROOM.y0, 0]} to={[ROOM.x1, ROOM.y1, ROOM.z]} tone="room" />
        <Box from={[MUG_AT.x - 0.17, MUG_AT.y - 0.17, ROOM.z]} to={[MUG_AT.x + 0.17, MUG_AT.y + 0.17, ROOM.z + 0.34]} tone="mug" />
        {SPOTS.map((s) => <Person key={`${s.x}-${s.y}`} {...s} />)}
        <circle className="og-mug-ring" cx={mug[0]} cy={mug[1] - 6} r="13" />

        <text className="og-label" x={FRAME_MID_X} y={FRAME_TOP[1] - 30} textAnchor="middle">One thermal frame</text>
        <text className="og-note" x={FRAME_MID_X} y={FRAME_TOP[1] - 12} textAnchor="middle">160 × 120 temperatures</text>
        <text className="og-title" x={LAYER_TOP[0] + 18} y={LAYER_TOP[1] - 14}>Owl</text>
        <text className="og-note" x={LAYER_TOP[0] + 18} y={LAYER_TOP[1] + 6}>718,550 weights, on the sensor</text>
        <text className="og-label" x={ROOM_FRONT[0]} y={ROOM_FRONT[1] + 26} textAnchor="middle">3 people</text>
        <text className="og-note" x={ROOM_FRONT[0]} y={ROOM_FRONT[1] + 44} textAnchor="middle">a point on each; the hot mug is not counted</text>
      </svg>
    </figure>
  );
}
