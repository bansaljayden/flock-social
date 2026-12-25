import React from 'react';

const SIZE = 60;
const RADIUS = 26;
const RING = 6;

// The crowd dial. `ink` is the figure's color, darker than the ring's so it reads on a card.
// Under Reduce Motion the reading is drawn at once.
const AnimatedDial = React.memo(function AnimatedDial({ score, color, ink = color }) {
  const textRef = React.useRef(null);
  const canvasRef = React.useRef(null);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const size = Math.round(SIZE * dpr);
    canvas.width = size;
    canvas.height = size;

    const say = (val) => { if (textRef.current) textRef.current.textContent = `${Math.round(val)}%`; };
    // A WebView can refuse a 2D context under memory pressure; the figure stays without the arc.
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      say(score);
      return undefined;
    }

    const draw = (val) => {
      ctx.clearRect(0, 0, size, size);
      if (val > 0) {
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, RADIUS * dpr, -Math.PI / 2, -Math.PI / 2 + (val / 100) * Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = RING * dpr;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      say(val);
    };

    const reduceMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      draw(score);
      return undefined;
    }

    let raf;
    const start = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const tick = (now) => {
      const t = Math.min(Math.max(now - start, 0) / 1200, 1);
      draw(ease(t) * score);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    draw(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score, color]);

  return (
    <div style={{ width: `${SIZE}px`, height: `${SIZE}px`, position: 'relative', flexShrink: 0 }}>
      {/* The glow is a SIBLING of the canvas: on a parent, every frame would re-rasterize the
          shadow. */}
      <div aria-hidden style={{ position: 'absolute', inset: 0, borderRadius: '50%', boxShadow: `0 4px 12px rgba(0,0,0,0.3), 0 0 8px ${color}30`, pointerEvents: 'none' }} />
      {/* The track is CSS, so it changes with the theme while the dial is on screen. */}
      <div aria-hidden style={{ position: 'absolute', inset: '1px', boxSizing: 'border-box', borderRadius: '50%', border: `${RING}px solid var(--border-default)` }} />
      <canvas ref={canvasRef} style={{ width: `${SIZE}px`, height: `${SIZE}px`, position: 'absolute', top: 0, left: 0, transform: 'translateZ(0)' }} />
      <div style={{ position: 'absolute', inset: '6px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-card-solid)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span ref={textRef} style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: ink, lineHeight: 1 }}>0%</span>
      </div>
    </div>
  );
});

export default AnimatedDial;
