// Starling as a technical drawing, for /ai (his ask, 2026-11-28: "a graphic of
// the [model] that we use ... more like a technical way ... the typical 3D
// modeling. Make it look very good"). Starling is gradient-boosted decision
// trees, not a neural network, so the drawing shows what it is: inputs go into
// a deck of 2,000 small trees, each fitted to what the ones before it got
// wrong; their outputs add up to one correction to the venue's usual week.
//
// Drawn in isometric projection from world coordinates (x to the lower right,
// y to the lower left, z up), so every slab, panel and bar shares one camera.
// Colours come from the page's .lp tokens through the .sg-* classes in
// AiPage.css; nothing here moves.

const K = 30;                 // pixels per world unit
const CX = 0.8660254 * K;     // cos 30°
const SY = 0.5 * K;           // sin 30°

const iso = (x, y, z = 0) => [(x - y) * CX, (x + y) * SY - z * K];
const pts = (list) => list.map(([x, y, z]) => iso(x, y, z).map((v) => v.toFixed(1)).join(',')).join(' ');

// The three faces a box shows this camera: its top, the face toward the lower
// left (+y) and the face toward the lower right (+x).
function boxFaces(x, y, z, w, d, h) {
  return {
    top: pts([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]]),
    left: pts([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]]),
    right: pts([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]]),
  };
}

function Box({ x, y, z = 0, w, d, h, tone }) {
  const f = boxFaces(x, y, z, w, d, h);
  return (
    <g className={`sg-box sg-${tone}`}>
      <polygon className="sg-f-left" points={f.left} />
      <polygon className="sg-f-right" points={f.right} />
      <polygon className="sg-f-top" points={f.top} />
    </g>
  );
}

// ---- the scene -------------------------------------------------------------

// The inputs, as a tower of slabs with the hour on top.
const INPUTS = ['Hour', 'Weather', 'Events nearby', 'Kind of place'];
const TOWER = { x: 0, y: 4.7, w: 1.3, d: 1.3, h: 0.34, pitch: 0.74 };
const slabZ = (i) => (INPUTS.length - 1 - i) * TOWER.pitch;

const CARDS = 6;              // panels drawn; the label says 2,000
const CARD = { x: 3.1, w: 2.6, h: 3.0, front: 5.5, step: 0.72 };
const cardY = (i) => CARD.front - i * CARD.step;                  // 0 is the front

// One small tree on a panel, in the panel's own (a, b) coordinates.
const NODES = [[0.5, 0.82], [0.27, 0.55], [0.73, 0.55]];
const LEAVES = [[0.13, 0.25], [0.39, 0.25], [0.61, 0.25], [0.87, 0.25]];
const EDGES = [[0, 1], [0, 2], [1, 3], [1, 4], [2, 5], [2, 6]];   // into NODES ++ LEAVES
const PATH = new Set(['0-2', '2-5']);                            // the branch one evening follows

const SIGMA = { x: 8.2, y: 4.0, r: 0.72, h: 0.5 };

// Twelve evening hours, front to back: the usual week, and tonight's lift.
const HOURS = [0.7, 1.0, 1.5, 2.1, 2.6, 2.9, 2.7, 2.2, 1.6, 1.1, 0.8, 0.55];
const LIFT = [0, 0, 0, 0.25, 0.45, 0.55, 0.5, 0.3, 0, 0, 0, 0];
const BAR = { x: 13.2, y: 5.8, w: 0.3, d: 0.3, gap: 0.36 };
const barY = (n) => BAR.y - n * BAR.gap;

const FLOOR = { x0: -1.4, x1: 14.4, y0: 0.8, y1: 7.2 };

const onCard = (i, a, b) => iso(CARD.x + a * CARD.w, cardY(i), b * CARD.h);

function Panel({ i }) {
  const y = cardY(i);
  const f = boxFaces(CARD.x, y - 0.08, 0, CARD.w, 0.08, CARD.h);
  const all = [...NODES, ...LEAVES];
  const front = i === 0;
  return (
    <g className="sg-panel" style={{ opacity: front ? 1 : 0.92 - i * 0.12 }}>
      <polygon className="sg-p-edge" points={f.right} />
      <polygon className="sg-p-edge" points={f.top} />
      <polygon className="sg-p-face" points={f.left} />
      {EDGES.map(([p, c]) => {
        const [x1, y1] = onCard(i, ...all[p]);
        const [x2, y2] = onCard(i, ...all[c]);
        const lit = front && PATH.has(`${p}-${c}`);
        return <line key={`${p}-${c}`} className={lit ? 'sg-branch is-path' : 'sg-branch'} x1={x1} y1={y1} x2={x2} y2={y2} />;
      })}
      {NODES.map(([a, b], n) => {
        const [cx, cy] = onCard(i, a, b);
        return <circle key={`n${n}`} className="sg-node" cx={cx} cy={cy} r={front ? 6 : 5} />;
      })}
      {LEAVES.map(([a, b], n) => {
        const [cx, cy] = onCard(i, a, b);
        const lit = front && n === 2;
        return <rect key={`l${n}`} className={lit ? 'sg-leaf is-path' : 'sg-leaf'} x={cx - 8} y={cy - 5} width="16" height="10" rx="2" />;
      })}
    </g>
  );
}

function Sigma() {
  const { x, y, r, h } = SIGMA;
  const [cx, cy] = iso(x, y, 0);
  const rx = r * K * 1.2247;
  const ry = r * K * 0.7071;
  const top = cy - h * K;
  return (
    <g className="sg-sigma">
      <path className="sg-s-side" d={`M${cx - rx},${cy} L${cx - rx},${top} A${rx},${ry} 0 0 1 ${cx + rx},${top} L${cx + rx},${cy} A${rx},${ry} 0 0 1 ${cx - rx},${cy} Z`} />
      <ellipse className="sg-s-top" cx={cx} cy={top} rx={rx} ry={ry} />
      <text className="sg-s-mark" x={cx} y={top + 7} textAnchor="middle">Σ</text>
    </g>
  );
}

function Arrow({ from, to }) {
  return <line className="sg-flow" x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} markerEnd="url(#sg-head)" />;
}

// The deck's title sits clear of its highest point: a panel's top edge slants
// up to the left, so the back panel's top-left corner is the top of the deck
// (2026-11-28: the note had touched it). TITLE_GAP is the space between that
// corner and the note's baseline.
const DECK_PEAK = Math.min(...Array.from({ length: CARDS }, (_, i) => onCard(i, 0, 1.03)[1]));
const DECK_MID_X = onCard(CARDS - 1, 0.5, 1)[0];
const TITLE_GAP = 16;
const NOTE_Y = DECK_PEAK - TITLE_GAP;
const TITLE_Y = NOTE_Y - 26;

// The frame: the floor's corners, room for the input names on the left and
// the deck's title above.
const FLOOR_AT = [[FLOOR.x0, FLOOR.y0, 0], [FLOOR.x1, FLOOR.y0, 0], [FLOOR.x1, FLOOR.y1, 0], [FLOOR.x0, FLOOR.y1, 0]];
const VIEW = (() => {
  const c = FLOOR_AT.map(([x, y]) => iso(x, y));
  const xs = c.map((p) => p[0]);
  const ys = c.map((p) => p[1]);
  const left = Math.min(...xs) - 64;
  const top = Math.min(TITLE_Y - 30, ...ys) - 8;
  const right = Math.max(...xs) + 8;
  const bottom = Math.max(...ys) + 8;
  return [left, top, right - left, bottom - top].map((v) => Math.round(v)).join(' ');
})();

const GRID = (() => {
  const lines = [];
  for (let gx = Math.ceil(FLOOR.x0); gx <= FLOOR.x1; gx += 1) lines.push([iso(gx, FLOOR.y0), iso(gx, FLOOR.y1)]);
  for (let gy = Math.ceil(FLOOR.y0); gy <= FLOOR.y1; gy += 1) lines.push([iso(FLOOR.x0, gy), iso(FLOOR.x1, gy)]);
  return lines;
})();

export default function StarlingGraphic() {
  const [sx, sy] = iso(SIGMA.x, SIGMA.y, SIGMA.h / 2);
  const sigmaR = SIGMA.r * K * 1.22;
  const frontBar = iso(BAR.x, BAR.y + BAR.d * 0.5, 1.4);
  const [labelX, labelY] = iso(BAR.x + 0.7, BAR.y + 1.0, 0);

  return (
    <figure className="ai-figure sg">
      <svg className="sg-svg" viewBox={VIEW} role="img" aria-labelledby="sg-title sg-desc">
        <title id="sg-title">How Starling makes a forecast</title>
        <desc id="sg-desc">
          The hour, the weather, events nearby and the kind of place go into 2,000 small
          decision trees, each one fitted to what the trees before it got wrong. Their outputs
          add up to one correction, which moves the venue’s usual week up or down: a busyness
          score from 0 to 100 for each hour.
        </desc>
        <defs>
          <marker id="sg-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path className="sg-head" d="M0,0 L10,5 L0,10 Z" />
          </marker>
        </defs>

        <polygon className="sg-floor" points={pts(FLOOR_AT)} />
        {GRID.map(([a, b], n) => (
          <line key={`g${n}`} className="sg-grid" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
        ))}

        {/* The inputs, bottom slab first so each covers the one below. */}
        {INPUTS.map((_, i) => INPUTS.length - 1 - i).map((i) => (
          <Box key={INPUTS[i]} x={TOWER.x} y={TOWER.y} z={slabZ(i)} w={TOWER.w} d={TOWER.d} h={TOWER.h} tone="input" />
        ))}
        {INPUTS.map((label, i) => {
          const [lx, ly] = iso(TOWER.x, TOWER.y + TOWER.d, slabZ(i) + TOWER.h * 0.5);
          const out = iso(TOWER.x + TOWER.w, TOWER.y + TOWER.d * 0.5, slabZ(i) + TOWER.h * 0.5);
          const to = onCard(0, 0, 0.78 - i * 0.18);
          return (
            <g key={label}>
              <text className="sg-label" x={lx - 10} y={ly + 5} textAnchor="end">{label}</text>
              <Arrow from={out} to={[to[0] - 3, to[1]]} />
            </g>
          );
        })}

        {Array.from({ length: CARDS }, (_, n) => CARDS - 1 - n).map((i) => <Panel key={i} i={i} />)}
        <text className="sg-title" x={DECK_MID_X} y={TITLE_Y} textAnchor="middle">2,000 trees</text>
        <text className="sg-note" x={DECK_MID_X} y={NOTE_Y} textAnchor="middle">each one fixes what the trees before it got wrong</text>

        <Arrow from={onCard(0, 1, 0.42)} to={[sx - sigmaR, sy]} />
        <Sigma />
        <Arrow from={[sx + sigmaR, sy - 2]} to={[frontBar[0] - 6, frontBar[1]]} />

        {/* The bars run back into the scene, so the back ones are drawn first. */}
        {HOURS.map((_, n) => HOURS.length - 1 - n).map((n) => (
          <g key={`b${n}`}>
            <Box x={BAR.x} y={barY(n)} w={BAR.w} d={BAR.d} h={HOURS[n]} tone="usual" />
            {LIFT[n] ? <Box x={BAR.x} y={barY(n)} z={HOURS[n]} w={BAR.w} d={BAR.d} h={LIFT[n]} tone="lift" /> : null}
          </g>
        ))}
        <text className="sg-label" x={labelX} y={labelY + 20} textAnchor="middle">Usual week + correction</text>
        <text className="sg-note" x={labelX} y={labelY + 40} textAnchor="middle">busyness for each hour, 0 to 100</text>
      </svg>
    </figure>
  );
}
