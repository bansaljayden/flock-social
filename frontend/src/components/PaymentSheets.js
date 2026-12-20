/** Moved out of App.js to get them off the boot path. */
import React from 'react';
import Icons from './ui/Icons';
// The still mascot, not the animated one: the empty state is a photograph and
// a sentence, never a rAF loop.
import { BirdieStill } from './ui/BirdieBird';

const PaymentSheets = ({
  // Picker state.
  showPaymentPicker,
  setShowPaymentPicker,
  paymentOptions,
  // Fallback sheet state. Shape: { method, routes, reason, payTo, amount }.
  paymentFallback,
  setPaymentFallback,
  // The one entry point for tapping a payment method. It arms the handoff race
  // and is what raises the fallback sheet. It stays in App.js.
  startPaymentHandoff,
  showToast,
  // The memoized light/dark pair from App.js, not the module-scope defaults of the same
  // names, so these must be passed or both sheets go light in dark mode.
  colors,
  styles,
  // Module-scope helpers in App.js, which exports none of them.
  DialogBehavior,
  paymentRoutes,
  paymentWebHost,
  openExternal,
}) => (
  <>
      {/* The pay surface. One sheet, whatever the payee has saved.
      */}
      {showPaymentPicker && paymentOptions && (() => {
        // Nothing is written into them meanwhile: the no-handle sentence below would be a
        // claim about a payee this sheet has not heard about yet.
        const loading = paymentOptions.loading === true;
        const methods = paymentOptions.methods || [];
        const payee = typeof paymentOptions.payTo === 'string' && paymentOptions.payTo.trim()
          ? paymentOptions.payTo.trim()
          : null;
        const close = () => setShowPaymentPicker(false);
        // A handle with nothing readable in it is not a handle.
        const readableHandle = (h) => {
          const t = typeof h === 'string' ? h.trim() : '';
          return /[a-zA-Z0-9]/.test(t) ? t : null;
        };
        const noHandleLine = payee
          ? `${payee} has not added a Venmo, Cash App, or Zelle handle.`
          : 'They have not added a Venmo, Cash App, or Zelle handle.';
        return (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 9999, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }} onClick={close}>
          <DialogBehavior onClose={close} label={`Pay ${payee || 'them'}`} />
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg) var(--r-lg) 0 0', padding: '20px', width: '100%', maxWidth: '420px', boxSizing: 'border-box', paddingBottom: 'calc(20px + var(--safe-bottom))' }} onClick={e => e.stopPropagation()}>
            {loading ? (
              /* The sentence beside the busy shapes, not inside them
                 (components/ui/Skeleton.js SkeletonStatus says why). */
              <>
                <p className="sr-only" role="status">Loading the ways to pay.</p>
                <div aria-busy="true">
                  <div className="skeleton" style={{ width: '45%', height: '22px', borderRadius: 'var(--r-xs)', margin: '0 0 8px' }} />
                  <div className="skeleton" style={{ width: '60%', height: '14px', borderRadius: '4px', margin: '0 0 18px' }} />
                  <div className="skeleton" style={{ width: '50%', height: '16px', borderRadius: '4px', margin: '2px 0 6px' }} />
                  <div className="skeleton" style={{ width: '35%', height: '12px', borderRadius: '4px', margin: '0 0 13px' }} />
                </div>
              </>
            ) : (
              <>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>Pay {payee || 'them'}</h3>
                {/* The money is the same whether or not there is a link to open. */}
                <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 14px' }}>${Number(paymentOptions.amount || 0).toFixed(2)} · {paymentOptions.note}</p>
              </>
            )}
            {loading ? null : methods.length > 0 ? methods.map((m, i) => {
              const r = paymentRoutes(m);
              // The first saved handle leads.
              const lead = i === 0;
              const handle = readableHandle(m.handle);
              const rowStyle = {
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px',
                width: '100%', boxSizing: 'border-box', padding: lead ? '2px 0 13px' : '13px 0',
                border: 'none', borderTop: lead ? 'none' : '1px solid var(--divider)',
                backgroundColor: 'transparent', textAlign: 'left', cursor: 'pointer',
              };
              const body = (
                <>
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: lead ? 'var(--t-body)' : 'var(--t-label)', fontWeight: lead ? '700' : '600', color: colors.navy, textDecoration: r.webUrl ? 'underline' : 'none', textUnderlineOffset: '3px' }}>
                      {r.webUrl ? `Pay on ${m.label}` : `Pay with ${m.label}`}
                    </span>
                    {handle && (
                      <span style={{ display: 'block', marginTop: '2px', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{handle}</span>
                    )}
                  </span>
                  <span style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                    {r.webUrl ? Icons.externalLink('var(--text-tertiary)', 16) : Icons.chevronRight('var(--text-tertiary)', 16)}
                  </span>
                </>
              );
              return r.webUrl ? (
                <a
                  className="hit44"
                  key={m.method}
                  href={r.webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    // The href is the honest destination and the fallback of last resort.
                    e.preventDefault();
                    startPaymentHandoff(m, paymentOptions);
                    close();
                  }}
                  style={rowStyle}
                >
                  {body}
                </a>
              ) : (
                <button className="hit44" type="button" key={m.method} onClick={() => {
                  startPaymentHandoff(m, paymentOptions);
                  close();
                }} style={rowStyle}>
                  {body}
                </button>
              );
            }) : (
              // Nothing to link to, so nothing that looks like a control.
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', padding: '2px 0 4px' }}>
                <BirdieStill size={64} style={{ flexShrink: 0 }} />
                <p style={{ margin: 0, fontSize: 'var(--t-label)', color: 'var(--text-secondary)', lineHeight: 1.5 }}>{noHandleLine}</p>
              </div>
            )}
            <button className="hit44" type="button" onClick={close} style={{ width: '100%', padding: '12px', border: 'none', borderTop: '1px solid var(--divider)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', marginTop: '10px' }}>Close</button>
          </div>
        </div>
        );
      })()}

      {/* The wallet app never came to the foreground, or there was never one to
          open. Either way the payer is owed an explanation and a route that
          works, instead of a tap that did nothing. See attemptPaymentHandoff. */}
      {paymentFallback && (() => {
        const { method: fm, routes: fr, reason, payTo, amount } = paymentFallback;
        const label = fm?.label || 'that app';
        const host = paymentWebHost(fr?.webUrl);
        const close = () => setPaymentFallback(null);
        return (
          <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 9999, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }} onClick={close}>
            <DialogBehavior onClose={close} label={`Pay ${payTo || 'them'} with ${label}`} />
            <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg) var(--r-lg) 0 0', padding: '20px', width: '100%', maxWidth: '420px', paddingBottom: 'calc(20px + var(--safe-bottom))' }} onClick={e => e.stopPropagation()}>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>
                {reason === 'instructions' ? `Pay ${payTo || 'them'} with ${label}` : `${label} did not open`}
              </h3>
              <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 14px', lineHeight: 1.5 }}>
                {reason === 'instructions'
                  ? (fr?.instructions || `Send ${fm?.handle || payTo} the money in ${label}, then come back here.`)
                  : `Nothing happened when your phone tried to open ${label}. That usually means it is not installed on this device.`}
              </p>
              {typeof amount === 'number' && (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '0 0 14px' }}>
                  You owe ${amount.toFixed(2)}{fm?.handle ? ` to ${fm.handle}` : ''}.
                </p>
              )}
              {fr?.webUrl && (
                <button className="hit44 glass-btn glass-primary" onClick={() => {
                  // A fresh tap, so this window.open is inside a user gesture and
                  // WKWebView will hand it to the system.
                  openExternal(fr.webUrl);
                  close();
                  showToast('After paying, tap "Mark as paid"');
                }} style={{ ...styles.gradientButton, padding: '14px', marginBottom: '8px' }}>
                  {host ? `Pay on ${host}` : `Pay ${label} in your browser`}
                </button>
              )}
              {!fr?.webUrl && reason === 'no-handoff' && (
                <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 14px', lineHeight: 1.5 }}>
                  Install {label}, or pay {fm?.handle || payTo} another way and mark it paid below.
                </p>
              )}
              <button className="hit44" onClick={close} style={{ width: '100%', padding: '12px', border: 'none', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>
                Close
              </button>
            </div>
          </div>
        );
      })()}
  </>
);

export default PaymentSheets;
