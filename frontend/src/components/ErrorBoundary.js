import React from 'react';
import { BirdieStill, BIRDIE, WARM_BIRD } from './ui/BirdieBird';
// These three are static: a second chunk could fail to download on the very screen that needs it.
import FloppyBird from './ui/FloppyBird';
import CrashReportButton, { CRASH_REPORT_NOTE, worthReporting } from './CrashReportButton';
import { healStaleBuild, NEWER_BUILD_NOTE } from '../lib/staleBuild';

export function isChunkLoadError(error) {
  return !!error && (
    error.name === 'ChunkLoadError' ||
    /Loading (CSS )?chunk/i.test(error.message || '')
  );
}
export const CHUNK_ERROR_TITLE = "Part of the app didn't load";
export const CHUNK_ERROR_BODY = "A piece of the app didn't finish downloading. That happens on a weak connection, or right after we ship an update. Nothing of yours is lost.";

/** The Sentry SDK loads on demand, only when there is a DSN and something has crashed. */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    // The error healIfStale found a newer build behind.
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

  // Navigating away and back must not land on the error state again.
  componentDidUpdate(prevProps) {
    if (!this.state.error) return;
    if (Object.is(prevProps.resetKey, this.props.resetKey)) return;
    this.setState({ error: null, eventId: null, componentStack: null });
  }

  componentDidCatch(error, info) {
    const label = this.props.label || 'root';
    // Console first: a crash must always leave a trace on the device log.
    console.error(`[ErrorBoundary:${label}]`, error, info && info.componentStack);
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
        // The reference id turns "it crashed" into a searchable report.
        if (eventId && this._mounted && this.state.error === error) this.setState({ eventId });
      })
      .catch(() => { /* reporting must never crash the fallback */ });
  }

  // A tab open across a deploy asks for a chunk the site no longer has. lib/staleBuild.js reloads
  // once when a newer build is live; a download that only failed keeps the card and its "Try
  // again".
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

    // A network event, not a bug.
    const isChunkError = isChunkLoadError(error);
    const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

    return (
      <div style={styles.screen} role="alert">
        <div style={styles.card}>
          {/* Eager: a lazy image on a crash screen would never arrive. */}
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
            {/* Not for a download that died. */}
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
          {/* Collapsed, so the failure and the reference id are read first. */}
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
