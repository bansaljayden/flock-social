import React, { useEffect, useRef } from 'react';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -9 * t));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

// The pad is why this layer is bigger than its box: the numbers come from the alignment pass and
// must not be nudged by eye.
const FLAP = { width: '159.43%', height: '113.38%', left: '-19.02%', top: '-13.38%' };
const FLAP_IN = 90;    // ms to open the wings
const FLAP_HOLD = 190; // ms spread
const FLAP_OUT = 190;  // ms to fold them back

const MAX_TURN = 12;       // degrees of head turn. Past ~15 the neck breaks.
// As a fraction of his width.
const HEAD_SLIDE = 0.014;
const HOP_HEIGHT = 0.26;   // hop apex, fraction of his width
const HOP_MS = 700;
const PERK_MS = 1100;
const IDLE_AFTER = 2600;   // ms of pointer silence before he entertains himself

const STEP_BUSY = 14;
const STEP_CALM = 28;
// How long a cached rect is trusted before it is re-read anyway.
const REMEASURE_MS = 250;

// Where the head meets the shoulders, in the head layer's own box.
const NECK = '66% 37%';

export const BIRDIE = {
  body: '/birdie/birdie-body',
  head: '/birdie/birdie-head',
  flap: '/birdie/birdie-flap',
};
export const WARM_BIRD = {
  body: '/birdie/warm-bird',
  head: '/birdie/warm-bird-head',
};
// Roost's own bird: the warm one from the chest up, on a navy disc. In percent of the disc.
export const ROOST_BIRD = {
  ...WARM_BIRD,
  disc: { width: '152%', height: '152%', left: '-53.5%', top: '10%' },
};

const pointer = { x: 0, y: 0, seen: false, at: -Infinity };
let pointerRefs = 0;

const onWindowPointer = (e) => {
  // Tracking a finger would turn every scroll into head motion.
  if (e.pointerType === 'touch') return;
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  pointer.seen = true;
  pointer.at = performance.now();
};

const onWindowPointerGone = (e) => {
  if (e && e.type === 'pointerout' && e.relatedTarget) return;
  pointer.at = -Infinity;
};

const retainPointer = () => {
  if (pointerRefs++ > 0) return;
  window.addEventListener('pointermove', onWindowPointer, { passive: true });
  window.addEventListener('pointerdown', onWindowPointer, { passive: true });
  window.addEventListener('pointerout', onWindowPointerGone, { passive: true });
  window.addEventListener('blur', onWindowPointerGone);
};

const releasePointer = () => {
  if (--pointerRefs > 0) return;
  pointerRefs = 0;
  window.removeEventListener('pointermove', onWindowPointer);
  window.removeEventListener('pointerdown', onWindowPointer);
  window.removeEventListener('pointerout', onWindowPointerGone);
  window.removeEventListener('blur', onWindowPointerGone);
};

const idleIn = (fn) =>
  window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 1500 }) : window.setTimeout(fn, 400);
const idleCancel = (h) =>
  window.requestIdleCallback ? window.cancelIdleCallback(h) : window.clearTimeout(h);

const PICTURE = { display: 'contents' };

const layer = {
  position: 'absolute',
  left: 0,
  top: 0,
  width: '100%',
  height: '100%',
  objectFit: 'contain',
  objectPosition: 'center bottom',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  // Promoted by the loop only while it runs, so a still bird holds no compositor texture.
  willChange: 'auto',
};

// display:contents on the <picture> is deliberate.
const Layer = React.forwardRef(({ file, eager = false, origin }, ref) => (
  <picture style={PICTURE}>
    <source type="image/webp" srcSet={`${file}-400.webp 1x, ${file}.webp 2x`} />
    <img
      ref={ref}
      src={`${file}-400.png`}
      srcSet={`${file}-400.png 1x, ${file}.png 2x`}
      alt=""
      draggable={false}
      decoding="async"
      loading={eager ? 'eager' : 'lazy'}
      style={origin ? { ...layer, transformOrigin: origin } : layer}
    />
  </picture>
));

// BirdieStill: no loop and no listeners. It draws body and head, because the body file's own
// head is deliberately soft and looks blurry without the other layer.
export function BirdieStill({ size = 96, bird = BIRDIE, style, eager = false }) {
  const layers = (
    <>
      <Layer file={bird.body} eager={eager} />
      <Layer file={bird.head} eager={eager} />
    </>
  );
  if (bird.disc) {
    return (
      <div style={{ width: size, height: size, position: 'relative', overflow: 'hidden', borderRadius: '50%', backgroundColor: 'var(--roost-disc, #0d2140)', ...style }} aria-hidden="true">
        <div style={{ position: 'absolute', ...bird.disc }}>{layers}</div>
      </div>
    );
  }
  return (
    <div style={{ width: size, height: size, position: 'relative', ...style }} aria-hidden="true">
      {layers}
    </div>
  );
}

export function BirdNote({
  bird = BIRDIE,
  size = 64,
  layout = 'stack',
  title,
  body,
  action,
  role,
  style,
}) {
  const words = (
    <>
      {title && (
        <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 4px' }}>{title}</p>
      )}
      {body && (
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{body}</p>
      )}
      {action && <div style={{ marginTop: '10px' }}>{action}</div>}
    </>
  );
  if (layout === 'row') {
    return (
      <div role={role} style={{ display: 'flex', alignItems: 'flex-end', gap: '12px', ...style }}>
        <BirdieStill bird={bird} size={Math.max(48, size)} style={{ flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0, paddingBottom: '2px' }}>{words}</div>
      </div>
    );
  }
  return (
    <div role={role} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '14px 0 6px', ...style }}>
      <BirdieStill bird={bird} size={size} />
      <div style={{ marginTop: '10px', maxWidth: '300px' }}>{words}</div>
    </div>
  );
}

export default function BirdieBird({ size = 200, style }) {
  const wrapRef = useRef(null);
  const bodyRef = useRef(null);
  const carrierRef = useRef(null);
  const headRef = useRef(null);
  const flapRef = useRef(null);
  const flapWebpRef = useRef(null);

  // Read through a ref, so resizing him does not tear the loop down.
  const sizeRef = useRef(size);
  sizeRef.current = size;

  useEffect(() => {
    const wrap = wrapRef.current;
    const body = bodyRef.current;
    const carrier = carrierRef.current;
    const head = headRef.current;
    const flap = flapRef.current;
    const flapWebp = flapWebpRef.current;
    if (!wrap || !body || !carrier || !head || !flap || !flapWebp) return undefined;

    const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let reduced = !!(mq && mq.matches);

    let curX = 0, curY = 0;   // smoothed aim, -1..1
    let prox = 0;             // smoothed proximity, 0..1
    let nearLatch = false;

    let idleReady = false, idleMoving = false;
    let idleFromX = 0, idleFromY = 0, idleToX = 0, idleToY = 0;
    let idleT0 = 0, idleDur = 700, idleNext = 0;

    let perkT0 = -Infinity;
    let hopT0 = -Infinity;

    let last = 0, raf = 0, running = false, inView = false, holding = false;

    let qBY = NaN, qBX = NaN, qBSY = NaN;
    let qHX = NaN, qHY = NaN, qHR = NaN;
    let qFA = NaN;

    // Cached: reading the rect right after writing transforms forces a layout every frame.
    let mx = 0, my = 0, mw = 0, mh = 0;
    let measuredAt = -Infinity;
    let stale = true;
    const invalidate = () => { stale = true; };

    const measure = (now) => {
      const r = wrap.getBoundingClientRect();
      mw = r.width || sizeRef.current;
      mh = r.height || sizeRef.current;
      // His head sits right of centre on the canvas, near the top.
      mx = r.left + mw * 0.66;
      my = r.top + mh * 0.21;
      measuredAt = now;
      stale = false;
    };

    const onHop = () => {
      const now = performance.now();
      // A re-tap mid-hop is ignored so it can't stutter.
      if (now - hopT0 < HOP_MS) return;
      hopT0 = now;
    };

    const startIdleMove = (now, fromX, fromY) => {
      idleFromX = fromX;
      idleFromY = fromY;
      const settle = Math.random() < 0.32;
      const dir = fromX > 0.12 ? -1 : fromX < -0.12 ? 1 : (Math.random() < 0.5 ? -1 : 1);
      const mag = settle ? 0.08 + Math.random() * 0.16 : 0.34 + Math.random() * 0.5;
      idleToX = clamp(dir * mag, -0.85, 0.85);
      idleToY = (Math.random() * 2 - 1) * 0.3;
      idleDur = settle ? 420 + Math.random() * 220 : 480 + Math.random() * 420;
      idleT0 = now;
      idleMoving = true;
    };

    const frame = (now) => {
      if (!running) { raf = 0; return; }
      raf = requestAnimationFrame(frame);

      const live = pointer.seen && now - pointer.at < IDLE_AFTER;
      // Anything with a deadline runs at full rate; breathing does not.
      const busy = live || idleMoving || prox > 0.002 ||
        now - hopT0 < HOP_MS || now - perkT0 < PERK_MS;
      const step = now - last;
      if (step < (busy ? STEP_BUSY : STEP_CALM)) return;

      // A negative dt would drive the smoothing backwards, a huge one would teleport him.
      const dt = clamp(step, 0, 64);
      last = now;

      if (stale || now - measuredAt > REMEASURE_MS) measure(now);
      const w = mw, h = mh, hx = mx, hy = my;

      let aimX, aimY, tau;

      if (live) {
        idleReady = false;
        // Most of the window maps onto his range, so he does not pin at full deflection.
        const reachX = Math.max(w * 2.5, window.innerWidth * 0.42);
        const reachY = Math.max(h * 2.0, window.innerHeight * 0.38);
        const nx = clamp((pointer.x - hx) / reachX, -1, 1);
        const ny = clamp((pointer.y - hy) / reachY, -1, 1);
        aimX = Math.sign(nx) * Math.pow(Math.abs(nx), 0.8);
        aimY = Math.sign(ny) * Math.pow(Math.abs(ny), 0.85);
        tau = 140;
      } else {
        if (!idleReady) {
          idleReady = true;
          idleMoving = false;
          idleToX = curX;
          idleToY = curY;
          idleNext = now + 500 + Math.random() * 900;
        }
        if (idleMoving) {
          const p = (now - idleT0) / idleDur;
          if (p >= 1) {
            idleMoving = false;
            idleNext = now + 1600 + Math.random() * 2800;
            aimX = idleToX;
            aimY = idleToY;
          } else {
            const e = easeOut(p);
            aimX = lerp(idleFromX, idleToX, e);
            aimY = lerp(idleFromY, idleToY, e);
          }
        } else {
          aimX = idleToX;
          aimY = idleToY;
          if (now >= idleNext) startIdleMove(now, idleToX, idleToY);
        }
        tau = 70;
      }

      const k = 1 - Math.exp(-dt / tau);
      curX = lerp(curX, aimX, k);
      curY = lerp(curY, aimY, k);

      let rawProx = 0;
      if (live) {
        const radius = Math.max(w * 2.6, 300);
        // Not Math.hypot, which is several times slower.
        const dx = pointer.x - hx, dy = pointer.y - hy;
        rawProx = clamp(1 - Math.sqrt(dx * dx + dy * dy) / radius, 0, 1);
      }
      prox = lerp(prox, rawProx, 1 - Math.exp(-dt / 180));

      if (rawProx > 0.55 && !nearLatch) {
        nearLatch = true;
        if (now - perkT0 > PERK_MS * 0.6) perkT0 = now;
      } else if (rawProx < 0.32) {
        nearLatch = false;
      }

      let perk = 0;
      const pt = (now - perkT0) / PERK_MS;
      if (pt >= 0 && pt < 1) {
        perk = pt < 0.16
          ? easeOutCubic(pt / 0.16)                 // snap to attention
          : 1 - easeOutCubic((pt - 0.16) / 0.84);   // and settle back down
      }

      let hopY = 0, hopSX = 1, hopSY = 1;
      const ht = (now - hopT0) / HOP_MS;
      if (ht >= 0 && ht < 1) {
        if (ht < 0.14) {
          const u = easeOutCubic(ht / 0.14);
          hopSY = 1 - 0.05 * u;
          hopSX = 1 + 0.05 * u;
        } else if (ht < 0.76) {
          // Stretched off the ground and into the landing, neutral at the apex.
          const p = (ht - 0.14) / 0.62;
          const arc = 4 * p * (1 - p);
          const vel = Math.abs(1 - 2 * p);
          hopY = -HOP_HEIGHT * w * arc;
          hopSY = 1 + 0.04 * vel;
          hopSX = 1 - 0.04 * vel;
        } else {
          const u = 1 - easeOutCubic((ht - 0.76) / 0.24);
          hopSY = 1 - 0.06 * u;
          hopSX = 1 + 0.06 * u;
        }
      }

      // Cross-faded rather than cut, so the swap reads as motion blur.
      let flapA = 0;
      const fe = now - hopT0;
      if (fe >= 0 && fe < FLAP_IN + FLAP_HOLD + FLAP_OUT) {
        flapA = fe < FLAP_IN
          ? easeOutCubic(fe / FLAP_IN)
          : fe < FLAP_IN + FLAP_HOLD
            ? 1
            : 1 - easeOutCubic((fe - FLAP_IN - FLAP_HOLD) / FLAP_OUT);
      }

      const breathPhase = (now / 4200) * Math.PI * 2;
      const breathe = 1 + Math.sin(breathPhase) * 0.008;
      const breathY = Math.sin(breathPhase) * h * -0.005;

      const bodyY =
        breathY +
        prox * h * -0.018 +   // stands a little taller while you're near
        perk * h * -0.06 +    // the perk itself
        hopY;

      const base = breathe * (1 + prox * 0.035) * (1 + perk * 0.015);

      const turn = clamp(curX * MAX_TURN, -MAX_TURN, MAX_TURN);
      const headX = curX * w * HEAD_SLIDE;
      const headY = curY * h * 0.018 + perk * h * -0.012;

      const nBY = Math.round(bodyY * 10);
      const nBX = Math.round(base * hopSX * 1000);
      const nBSY = Math.round(base * hopSY * 1000);
      if (nBY !== qBY || nBX !== qBX || nBSY !== qBSY) {
        qBY = nBY; qBX = nBX; qBSY = nBSY;
        const t = `translate(0px, ${nBY / 10}px) scale(${nBX / 1000}, ${nBSY / 1000})`;
        body.style.transform = t;
        carrier.style.transform = t;
        // The flap frame is a whole bird, so the head layer hides while it is up.
        flap.style.transform = t;
      }

      const nHX = Math.round(headX * 10);
      const nHY = Math.round(headY * 10);
      const nHR = Math.round(turn * 100);
      if (nHX !== qHX || nHY !== qHY || nHR !== qHR) {
        qHX = nHX; qHY = nHY; qHR = nHR;
        head.style.transform =
          `translate(${nHX / 10}px, ${nHY / 10}px) rotate(${nHR / 100}deg)`;
      }

      const nFA = Math.round(flapA * 1000);
      if (nFA !== qFA) {
        qFA = nFA;
        flap.style.opacity = nFA / 1000;
        // So folded wings do not show through the spread ones.
        const under = (1000 - nFA) / 1000;
        body.style.opacity = under;
        carrier.style.opacity = under;
      }
    };

    // will-change is what promotes, so dropping it hands the texture back.
    const promote = (on) => {
      const v = on ? 'transform' : 'auto';
      body.style.willChange = v;
      carrier.style.willChange = v;
      head.style.willChange = v;
      flap.style.willChange = on ? 'transform, opacity' : 'auto';
    };

    // Called whenever the loop stops, so he is never parked mid-flap.
    const clearFlap = () => {
      if (qFA === 0) return;
      qFA = 0;
      flap.style.opacity = '0';
      body.style.opacity = '';
      carrier.style.opacity = '';
    };

    // The photographed rest pose: nothing half-faded, nothing promoted.
    const rest = () => {
      qBY = qBX = qBSY = qHX = qHY = qHR = NaN;
      body.style.transform = '';
      carrier.style.transform = '';
      head.style.transform = '';
      flap.style.transform = '';
      clearFlap();
    };

    // React never sets src/srcSet here, so it will not fight these writes.
    let flapArmed = false;
    let idleHandle = 0;
    const armFlap = () => {
      if (flapArmed) return;
      flapArmed = true;
      idleHandle = idleIn(() => {
        idleHandle = 0;
        // The <source> first, then the <img>.
        flapWebp.srcset = `${BIRDIE.flap}-400.webp 1x, ${BIRDIE.flap}.webp 2x`;
        flap.srcset = `${BIRDIE.flap}-400.png 1x, ${BIRDIE.flap}.png 2x`;
        flap.src = `${BIRDIE.flap}-400.png`;
      });
    };

    const start = () => {
      if (running || reduced || !inView || document.hidden) return;
      running = true;
      // Behind the gate by a frame so the first callback renders.
      last = performance.now() - STEP_BUSY - 1;
      stale = true;
      promote(true);
      if (!holding) { retainPointer(); holding = true; }
      wrap.addEventListener('pointerdown', onHop, { passive: true });
      window.addEventListener('scroll', invalidate, { passive: true, capture: true });
      window.addEventListener('resize', invalidate, { passive: true });
      armFlap();
      raf = requestAnimationFrame(frame);
    };

    const stop = () => {
      if (!running) return;
      running = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (holding) { releasePointer(); holding = false; }
      wrap.removeEventListener('pointerdown', onHop);
      window.removeEventListener('scroll', invalidate, true);
      window.removeEventListener('resize', invalidate);
      promote(false);
      clearFlap();
    };

    const io = new IntersectionObserver((entries) => {
      inView = entries[entries.length - 1].isIntersecting;
      stale = true;
      if (inView) start(); else stop();
    }, { threshold: 0.05 });
    io.observe(wrap);

    // A rAF loop behind a backgrounded app is pure battery, and not every browser stops it.
    const onVisibility = () => { if (document.hidden) stop(); else start(); };
    document.addEventListener('visibilitychange', onVisibility);

    // Reduced motion is a live setting: turning it on stops a bird already moving.
    const onReduced = () => {
      reduced = !!(mq && mq.matches);
      if (reduced) { stop(); rest(); } else start();
    };
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', onReduced);
      else if (mq.addListener) mq.addListener(onReduced);
    }

    // His own container can resize him, which no window event reports.
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(invalidate) : null;
    if (ro) ro.observe(wrap);

    return () => {
      stop();
      io.disconnect();
      if (ro) ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      if (mq) {
        if (mq.removeEventListener) mq.removeEventListener('change', onReduced);
        else if (mq.removeListener) mq.removeListener(onReduced);
      }
      if (idleHandle) { idleCancel(idleHandle); idleHandle = 0; }
    };
  }, []);

  return (
    <div
      ref={wrapRef}
      style={{ width: size, height: size, position: 'relative', touchAction: 'manipulation', ...style }}
      aria-hidden="true"
    >
      <Layer ref={bodyRef} file={BIRDIE.body} origin="50% 88%" />
      <div
        ref={carrierRef}
        style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', transformOrigin: '50% 88%', willChange: 'auto' }}
      >
        <Layer ref={headRef} file={BIRDIE.head} origin={NECK} />
      </div>
      {/* A <source> with no srcset is skipped, so nothing loads until armed. */}
      <picture style={PICTURE}>
        <source ref={flapWebpRef} type="image/webp" />
        <img
          ref={flapRef}
          alt=""
          draggable={false}
          decoding="async"
          fetchPriority="low"
          style={{ ...layer, ...FLAP, opacity: 0, pointerEvents: 'none', transformOrigin: '50% 88%' }}
        />
      </picture>
    </div>
  );
}
