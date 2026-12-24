// The confirm-your-email sheet.
import React from 'react';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from './ui/SupportAddress';

const VerifyEmailSheet = ({
  DialogBehavior,
  authUser,
  checkEmailConfirmedNow,
  isDark,
  resendVerification,
  setVerifyPrompt,
  verifyChecking,
  verifyCooldown,
  verifyLinkSent,
  verifyNote,
  verifyPrompt,
  verifyRefused,
}) => verifyPrompt && (
    <div
      onClick={() => setVerifyPrompt(null)}
      style={{ position: 'fixed', inset: 0, zIndex: 300, backgroundColor: 'var(--modal-backdrop)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }}
    >
      {/* The one sheet in the file that was missing this: no Escape, no focus
          trap, and Tab walked straight out into the screen behind it. */}
      <DialogBehavior onClose={() => setVerifyPrompt(null)} label="Confirm your email" />
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '22px 20px calc(22px + var(--safe-bottom))' }}>
        <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px' }}>Confirm your email first</h3>
        <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>
          The link goes to {authUser?.email || 'your inbox'}. Open it and you can {verifyPrompt} right away.
        </p>
        {verifyNote && <p role="status" style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', margin: '0 0 12px' }}>{withSupportAddress(verifyNote)}</p>}
        <button
          className="hit44"
          onClick={resendVerification}
          disabled={verifyCooldown > 0 || verifyRefused}
          style={{ width: '100%', height: '48px', borderRadius: 'var(--r-md)', border: 'none', background: isDark ? '#f1ede0' : '#1e293b', color: isDark ? '#1e293b' : '#ffffff', fontSize: 'var(--t-body)', fontWeight: '600', cursor: verifyCooldown > 0 ? 'not-allowed' : 'pointer', opacity: verifyCooldown > 0 ? 0.5 : 1 }}
        >
          {/* A suppressed address cannot be helped by pressing this, and the note above
              it now says so. */}
          {verifyRefused
            ? 'We cannot mail that address'
            : verifyCooldown > 0 ? `Send it again in ${verifyCooldown}s` : (verifyLinkSent ? 'Send the link again' : 'Send the link')}
        </button>
        <button
          className="hit44"
          onClick={checkEmailConfirmedNow}
          disabled={verifyChecking}
          style={{ width: '100%', height: '48px', marginTop: '8px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: verifyChecking ? 'default' : 'pointer', opacity: verifyChecking ? 0.6 : 1 }}
        >
          {verifyChecking ? 'Checking' : "I've confirmed"}
        </button>
        {/* Starting a plan is the one thing here that has a way through with no account. */}
        {verifyPrompt === 'start a flock' && (
          <a
            className="hit44"
            href="https://www.flockcorp.com/start"
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '48px', marginTop: '8px', boxSizing: 'border-box', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '600', textDecoration: 'none' }}
          >
            Start a plan without an account
          </a>
        )}
        <button
          className="hit44"
          onClick={() => setVerifyPrompt(null)}
          style={{ width: '100%', height: '44px', marginTop: '8px', borderRadius: 'var(--r-md)', border: 'none', background: 'none', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}
        >
          Not now
        </button>
      </div>
    </div>
  );

export default VerifyEmailSheet;
