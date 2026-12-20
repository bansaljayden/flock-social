import React from 'react';

/* The hero's reel draws it with `rim`, the ten slices that give a tilted phone its solid
   edge (HeroReel.js); How it works draws it flat. */
const RIM = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export function PhoneStatus() {
  return (
    <div className="lp-reel-status" aria-hidden="true">
      <span>7:15</span>
      <i className="lp-reel-island" />
      <i className="lp-reel-battery" />
    </div>
  );
}

export default function PhoneDevice({ rim = false, children }) {
  return (
    <div className="lp-reel-device">
      {rim ? (
        <span className="lp-reel-rim" aria-hidden="true">
          {RIM.map((k) => <i key={k} style={{ '--k': k }} />)}
        </span>
      ) : null}
      <div className="lp-reel-front">
        <div className="lp-reel-glass">
          <PhoneStatus />
          {children}
        </div>
      </div>
    </div>
  );
}
