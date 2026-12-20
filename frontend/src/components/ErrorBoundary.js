import React from 'react';
import { BirdieStill, BIRDIE, WARM_BIRD } from './ui/BirdieBird';
// STATICALLY imported on purpose, against this file's own rule about the entry chunk.
import FloppyBird from './ui/FloppyBird';
// Static for the same reason as the game: a button lazy-loaded from a second
// chunk could fail to download on the very screen that needs it.
import CrashReportButton, { CRASH_REPORT_NOTE, worthReporting } from './CrashReportButton';
// Static for the same reason again: this is what gets a tab past a chunk the
// site no longer has, and a second chunk is the thing that just failed.
import { healStaleBuild, NEWER_BUILD_NOTE } from '../lib/staleBuild';

/** A failed lazy chunk: a network event, not a bug. */
export function isChunkLoadError(error) {
  return !!error && (
    error.name === 'ChunkLoadError' ||
    /Loading (CSS )?chunk/i.test(error.message || '')
  );
}
export const CHUNK_ERROR_TITLE = "Part of the app didn't load";
export const CHUNK_ERROR_BODY = "A piece of the app didn't finish downloading. That happens on a weak connection, or right after we ship an update. Nothing of yours is lost.";

/**
 * This class reports through the exact same SDK, but loads it on demand and only when
 * there is a DSN AND something has actually crashed.
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    // newerBuildFor is the error healIfStale found a newer build behind.
    this.state = { error: null, eventId: null, componentStack: null, newerBuildFor: null };
    this._mounted = false;
    this.reload = this.reload.bind(this);
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidMount() {
    this._mounted = true;
  }

  componentWillUnmount() {
    this._mounted = false;
  }

  // Navigating away from a crashed screen and back must not land on the error state
  // again.
  componentDidUpdate(prevProps) {
    if (!this.state.error) return;
    if (Object.is(prevProps.resetKey, this.props.resetKey)) return;
    this.setState({ error: null, eventId: null, componentStack: null });
  }

  componentDidCatch(error, info) {
    const label = this.props.label || 'root';
    // Console first and unconditionally. Sentry is best-effort; a crash must
    // always leave a trace someone can read off a device log.
    console.error(`[ErrorBoundary:${label}]`, error, info && info.componentStack);
    // Kept only while it still describes the error on screen.
    if (this.state.error === error) {
      this.setState({ componentStack: (info && info.componentStack) || null });
    }
    this.healIfStale(error);

    if (!process.env.REACT_APP_SENTRY_DSN) return; // silent when unconfigured
    import('@sentry/react')
      .then((Sentry) => {
        const eventId = Sentry.captureException(error, {
          tags: { boundary: label },
          contexts: { react: { componentStack: info && info.componentStack } },
        });
        // The reference id is the one thing that turns "it crashed" into a searchable
        // report, so surface it to the user.
        if (eventId && this._mounted && this.state.error === error) this.setState({ eventId });
      })
      .catch(() => { /* reporting must never crash the fallback */ });
  }

  // A chunk the site no longer has: a tab that was open across a deploy, past
  // what the deploy keeps of earlier builds. lib/staleBuild.js asks the site,
  // and reloads the page once when a newer build is live, so the person lands
  // in the new version without reading a card first. Every other answer leaves
  // the card that is already on screen: a download that died on a weak
  // connection is not reloaded, because "Try again" gets it and a reload would
  // cost the person the screen they are on.
  healIfStale(error) {
    if (!isChunkLoadError(error)) return;
    const stillOnScreen = () => this._mounted && this.state.error === error;
    healStaleBuild(error, { reload: this.reload, stillWanted: stillOnScreen })
      .then((answer) => {
        if (answer === 'newer' && stillOnScreen()) this.setState({ newerBuildFor: error });
      })
      .catch(() => { /* the card on screen already says what to do */ });
  }

  reload() {
    window.location.reload();
  }

  reset() {
    this.setState({ error: null, eventId: null, componentStack: null });
    if (typeof this.props.onReset === 'function') this.props.onReset();
  }

  render() {
    const { error, eventId, componentStack, newerBuildFor } = this.state;
    if (!error) return this.props.children;
    const label = this.props.label || 'root';
    const newerBuild = newerBuildFor === error;

    // Development: hand the error straight back to React.
    if (process.env.NODE_ENV === 'development') throw error;

    if (typeof this.props.fallback === 'function') {
      return this.props.fallback({ error, eventId, reload: this.reload, reset: this.reset, componentStack, label, newerBuild });
    }
    if (this.props.fallback) return this.props.fallback;

    const canReset = typeof this.props.onReset === 'function';

    // A failed lazy chunk is a network event, not a bug: the download died on weak
    // signal, or a deploy replaced the file mid-session.
    const isChunkError = isChunkLoadError(error);
    const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

    return (
      <div style={styles.screen} role="alert">
        <div style={styles.card}>
          {/* Eager: this card IS the fold, and a lazy image on a crash screen would be
              the one bird that never arrives. */}
          <BirdieStill bird={isChunkError ? WARM_BIRD : BIRDIE} size={72} eager style={{ margin: '0 0 12px' }} />
          <h1 style={styles.title}>{isChunkError ? CHUNK_ERROR_TITLE : 'The app hit an error'}</h1>
          {isChunkError ? (
            <p style={styles.body}>{CHUNK_ERROR_BODY}</p>
          ) : (
            <p style={styles.body}>
              This screen stopped working and had to close. Your account, your flocks
              and your messages are saved on the server. Anything you were typing here
              is gone.
            </p>
          )}
          <p style={styles.body}>
            {offlineNow
              ? "You're offline right now. Reload once you're back on signal."
              : newerBuild ? NEWER_BUILD_NOTE : 'Reloading gets you back in.'}
          </p>

          <div style={styles.actions}>
            <button
              type="button"
              onClick={this.reload}
              className="glass-btn glass-primary"
              style={styles.button}
            >
              Reload the app
            </button>
            {canReset && (
              <button
                type="button"
                onClick={this.reset}
                className="glass-btn glass-secondary"
                style={styles.button}
              >
                {this.props.resetLabel || 'Go back'}
              </button>
            )}
            {/* Not for a download that died: that is the network, not a bug,
                and there is nothing in it for us to fix. */}
            {worthReporting(error) && (
              <CrashReportButton
                error={error}
                componentStack={componentStack}
                label={label}
                className="glass-btn glass-secondary"
                style={styles.button}
              />
            )}
          </div>
          {worthReporting(error) && <p style={styles.detail}>{CRASH_REPORT_NOTE}</p>}

          {eventId && <p className="selectable" style={styles.detail}>Reference {eventId}</p>}
          {/* Something to do while you wait for a reload. Collapsed by
              default so the failure and the reference id are read first. */}
          <FloppyBird />
        </div>
      </div>
    );
  }
}

const styles = {
  screen: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    padding: 'calc(24px + var(--safe-top)) 20px calc(24px + var(--safe-bottom))',
    background: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-body)',
  },
  card: {
    width: '100%',
    maxWidth: 360,
    boxSizing: 'border-box',
    background: 'var(--bg-card-solid)',
    border: '1px solid var(--border-color)',
    borderRadius: 'var(--r-lg)',
    boxShadow: 'var(--card-shadow)',
    padding: 24,
  },
  title: {
    margin: '0 0 10px',
    fontSize: 'var(--t-title)',
    fontWeight: 600,
    letterSpacing: '-0.01em',
    color: 'var(--text-primary)',
  },
  body: {
    margin: '0 0 12px',
    fontSize: 'var(--t-body)',
    lineHeight: 1.55,
    color: 'var(--text-secondary)',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
    margin: '18px 0 0',
  },
  button: {
    flex: '1 1 140px',
    padding: '12px 16px',
    borderRadius: 'var(--r-md)',
    fontSize: 'var(--t-body)',
    fontWeight: 600,
  },
  detail: {
    margin: '14px 0 0',
    fontSize: 'var(--t-micro)',
    lineHeight: 1.5,
    wordBreak: 'break-word',
    color: 'var(--text-tertiary)',
  },
};

export default ErrorBoundary;
