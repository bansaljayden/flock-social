// Completed and cancelled plans, each one tap from happening again.
import React from 'react';
import { BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import { FlockListSkeleton } from '../components/ui/Skeleton';
import useEdgeSwipeBack from '../hooks/useEdgeSwipeBack';
import { initialOf } from '../lib/initialOf';
import { wasCalledOff } from '../lib/planNight';

export default function PastFlocksScreen({
  // Declared at App.js module scope and shared with screens other than this one, so it
  // stays declared there and arrives here.
  DialogBehavior,
  // Everything else is declared in FlockAppInner and stays declared there.
  colors,
  handleRerunFlock,
  loadPastFlocks,
  pastFlocks,
  pastFlocksError,
  pastFlocksLoading,
  rerunningFlockId,
  setCurrentScreen,
  styles,
}) {
    // Back, from the arrow, Escape or a swipe from the left edge
    // (hooks/useEdgeSwipeBack.js). One function so the three cannot differ.
    const leave = () => setCurrentScreen('main');
    const edgeBack = useEdgeSwipeBack(leave);
    const currentYear = new Date().getFullYear();
    const formatPastDate = (iso) => {
      if (!iso) return null;
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return null;
      const opts = { month: 'short', day: 'numeric' };
      if (d.getFullYear() !== currentYear) opts.year = 'numeric';
      return d.toLocaleDateString('en-US', opts);
    };
    return (
      <div key="past-flocks-container" ref={edgeBack} className="screen-enter" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
        <DialogBehavior modal={false} onClose={leave} />
        <div style={{ padding: '12px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--divider)', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0 }}>
          <button aria-label="Back" className="hit44" onClick={leave} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft(colors.navy, 20)}</button>
          <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>Past flocks</h1>
        </div>

        <div style={{ flex: 1, padding: '16px', overflowY: 'auto' }}>
          {pastFlocksLoading && !pastFlocks && <FlockListSkeleton past label="Loading past flocks" />}

          {!pastFlocksLoading && pastFlocksError && (
            <div style={{ ...styles.card, marginBottom: '10px' }}>
              {/* A bird beside a failure, not instead of one. */}
              <BirdNote
                layout="row"
                size={48}
                bird={WARM_BIRD}
                role="alert"
                title={pastFlocksError}
                action={<button className="hit44 glass-btn glass-navy" onClick={loadPastFlocks} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>Try again</button>}
              />
            </div>
          )}

          {/* A claim about the user's history, so it waits for a fetch that
              actually landed (pastFlocks stays null until one does). */}
          {!pastFlocksLoading && !pastFlocksError && pastFlocks && pastFlocks.length === 0 && (
            <BirdNote
              size={96}
              bird={WARM_BIRD}
              title="Nothing here yet"
              style={{ marginTop: '36px' }}
            />
          )}

          {/* Not gated on the error flag: a failed refresh must not delete the
              list on screen. The error card above says the refresh missed. */}
          {pastFlocks && pastFlocks.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {pastFlocks.map(pf => {
                const dateLabel = formatPastDate(pf.event_time);
                const members = Array.isArray(pf.members) ? pf.members : [];
                const busy = rerunningFlockId === pf.id;
                const [mark, word] = pf.status !== 'cancelled' ? ['check', 'Happened']
                  : wasCalledOff(pf.status, pf.event_time) ? ['x', 'Cancelled'] : ['clock', 'Over'];
                return (
                  <div key={pf.id} style={{ padding: '14px 16px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', boxShadow: 'var(--card-shadow-sm)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', marginBottom: '8px' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <h3 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: 0, lineHeight: 1.2 }}>{pf.name}</h3>
                        {pf.venue_name && (
                          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '3px 0 0', display: 'flex', alignItems: 'center', gap: '3px' }}>{Icons.mapPin(colors.textSecondary, 12)} {pf.venue_name}</p>
                        )}
                      </div>
                      <span style={{ fontSize: 'var(--t-meta)', padding: '3px 8px', borderRadius: 'var(--r-sm)', fontWeight: '500', flexShrink: 0, whiteSpace: 'nowrap', backgroundColor: 'var(--icon-bg)', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '3px' }}>
                        {Icons[mark]('var(--text-secondary)', 12)} {word}
                      </span>
                    </div>
                    {/* flexWrap: at 320px a full avatar stack + date + button cannot
                        share one line; the button wraps under instead of pushing the card
                        into horizontal overflow. */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                        <div style={{ display: 'flex', flexShrink: 0 }}>
                          {members.slice(0, 4).map((m, j) => (
                            <div key={m.id ?? j} style={{ width: '24px', height: '24px', borderRadius: '50%', border: '2px solid var(--bg-card-solid)', backgroundColor: colors.navyMidBg, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', marginLeft: j > 0 ? '-6px' : 0 }}>
                              {m.profile_image_url
                                ? <img src={m.profile_image_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                : <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white' }}>{initialOf(m.name)}</span>}
                            </div>
                          ))}
                          {members.length > 4 && <div style={{ width: '24px', height: '24px', borderRadius: '50%', border: '2px solid var(--bg-card-solid)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, marginLeft: '-6px' }}>+{members.length - 4}</div>}
                        </div>
                        {dateLabel && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', padding: '2px 8px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', color: colors.navy, whiteSpace: 'nowrap' }}>{dateLabel}</span>}
                      </div>
                      <button
                        className="hit44 glass-btn glass-navy"
                        aria-label={`Do ${pf.name} again`}
                        disabled={busy}
                        onClick={() => handleRerunFlock(pf)}
                        style={{ padding: '8px 14px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1, flexShrink: 0 }}
                      >{busy ? 'Starting…' : 'Do it again'}</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
}
