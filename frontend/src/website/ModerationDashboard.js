import React, { useEffect, useState, useCallback, useRef } from 'react';
import { getToken, BASE_URL, ensureFreshSession, storedSessionIsThisTabs } from '../services/api';
import Icons from '../components/ui/Icons';
import { connectSocket, onModerationReport } from '../services/socket';

// Backed by GET/PUT /api/admin/reports + GET /api/admin/moderation-actions, all gated
// server-side by requireAdmin.

const REASON_LABEL = {
  harassment: 'Harassment', hate: 'Hate speech', sexual: 'Sexual content',
  violence: 'Violence/threats', self_harm: 'Self-harm', spam: 'Spam', other: 'Other',
};
// One entry per value in VALID_CONTENT_TYPES (backend/routes/moderation.js).
const TYPE_LABEL = {
  flock_message: 'Flock message', dm: 'Direct message', story: 'Story',
  profile: 'Profile', venue_review: 'Venue review', venue_promotion: 'Venue promotion',
  guest_rsvp: 'Guest RSVP', venue_event: 'Venue event',
  // A venue owner's reply to a review, reported on its own (migration 114).
  venue_reply: 'Venue owner reply',
};
// Types that appear in the AUDIT LOG only, never in the queue.
const AUDIT_TYPE_LABEL = { venue_profile: 'Venue profile', web_plan: 'Website plan' };
// One entry per value migration 020 allows in moderation_actions.action.
const ACTION_LABEL = {
  content_hidden: 'Content hidden', content_restored: 'Content restored',
  // 'user_warned' has been legal in the moderation_actions CHECK since
  // migration 001 and nothing wrote one until the Warn control below existed.
  user_warned: 'User warned', user_banned: 'User banned', user_unbanned: 'User unbanned',
  dismissed: 'Report dismissed', tier_changed: 'Venue tier changed',
  venue_verified: 'Venue verified', venue_unverified: 'Venue verification removed',
  evidence_viewed: 'Evidence viewed',
};
const PRIOR_ACTION_LABEL = {
  content_hidden: 'took content down', content_restored: 'restored content',
  user_warned: 'warned them', user_banned: 'banned them', user_unbanned: 'unbanned them',
  dismissed: 'dismissed the report', tier_changed: 'changed their venue tier',
  venue_verified: 'verified their venue', venue_unverified: 'removed their venue verification',
};
const HIDEABLE = {
  flock_message: true, dm: true, story: true, profile: false,
  venue_review: true, venue_promotion: true, guest_rsvp: true, venue_event: true,
  // Hiding a reply takes the reply down and leaves the review (migration 114).
  venue_reply: true,
};
// The queue serves 'open' and (via the duplicate-report check) 'under_review'.
// Both are unhandled; resolved and dismissed are finished.
const UNHANDLED_STATUS = { open: true, under_review: true };

// Every lookup on the maps above goes through this.
const own = (map, key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined);
const typeLabel = (t) => own(TYPE_LABEL, t) || own(AUDIT_TYPE_LABEL, t) || t || 'content';
const actionLabel = (a) => own(ACTION_LABEL, a) || String(a || '').replace(/_/g, ' ');
// Mid-sentence form. Only the first letter drops, so "Guest RSVP" reads as
// "guest RSVP" in "Hide this guest RSVP?" instead of the shouted-down "guest rsvp".
const lowerLabel = (t) => {
  const s = typeLabel(t);
  return s.charAt(0).toLowerCase() + s.slice(1);
};

const needsSignIn = (m) => /403|admin access|token|session expired|sign in/i.test(String(m || ''));

// CHILD SAFETY, ON THE SCREEN WHERE THE DECISION IS MADE
const isChildSafety = (r) => (
  typeof r.child_safety === 'boolean' ? r.child_safety : r.reason === 'sexual'
);

// Re-arming on each chunk of progress, which is what api.js does, needs a streaming
// reader this file has no other use for.
const ADMIN_FETCH_TIMEOUT_MS = 20000;
const ADMIN_TIMEOUT_COPY = 'That took too long. It may or may not have gone through. Press Refresh and check the card before trying again.';
async function adminFetch(path, options = {}) {
  // A renewal that cannot reach the server leaves the fetch below to say so.
  const renewal = ensureFreshSession();
  if (renewal) await renewal.catch(() => {});
  const token = getToken();
  // Another tab of this browser signed in as somebody else: a takedown or a ban from this
  // console would be recorded as theirs (services/api.js).
  if (!storedSessionIsThisTabs(token)) {
    throw new Error('This browser is signed in to a different account in another tab. Reload this page before acting.');
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = null;
  const arm = () => {
    if (!controller) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), ADMIN_FETCH_TIMEOUT_MS);
  };
  arm();
  try {
    let res;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        ...options,
        ...(controller ? { signal: controller.signal } : {}),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(options.headers || {}) },
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error(ADMIN_TIMEOUT_COPY);
      throw new Error('The console could not reach the server. Check your connection and press Refresh.');
    }
    arm(); // the headers landed; the body gets its own window
    let data;
    try {
      data = await res.json();
    } catch (err) {
      // Two different facts, and they must not reach the moderator as one.
      if (err && err.name === 'AbortError') throw new Error(ADMIN_TIMEOUT_COPY);
      data = {};
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const fmt = (t) => {
  if (!t) return '';
  const d = new Date(t);
  // toLocaleString on an unparseable value prints the literal string "Invalid Date" next
  // to a real one, which reads as a timestamp nobody can question.
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-US');
};

const LIST_LIMIT = 200;
// __tests__ pin the two against each other.
const WINDOW_MAX = 1000;

// Must match the LIMIT on GET /api/admin/venues/unverified in backend/routes/admin.js.
const VENUE_LIST_LIMIT = 200;

// Must match WEB_PLAN_LIST_LIMIT in backend/routes/admin.js.
const WEB_PLAN_LIST_LIMIT = 100;
const SITE_ORIGIN = 'https://www.flockcorp.com';
// Only the path of a website plan's page becomes a link, whatever the server sent.
const WEB_PLAN_PATH = /^\/w\/[A-Za-z0-9]{8,64}$/;
// The server keeps a plan it took down on its list, cancelled and with no link.
const webPlanIsDown = (p) => p.status === 'cancelled' && !p.link;

// Drops the entries of a map keyed by row id whose rows are no longer listed.
const keepListed = (rows) => {
  const listed = new Set(rows.map((row) => String(row.id)));
  return (prev) => {
    const keys = Object.keys(prev).filter((k) => !listed.has(k));
    if (keys.length === 0) return prev;
    const next = { ...prev };
    for (const k of keys) delete next[k];
    return next;
  };
};

// How long a request has been sitting, in whole days, from the timestamp the server sent.
const reportAge = (t) => {
  const d = daysWaiting(t);
  if (d == null || d < 1) return '';
  return `  \u00b7  waiting ${d} ${d === 1 ? 'day' : 'days'}`;
};

const daysWaiting = (t) => {
  if (!t) return null;
  const then = new Date(t).getTime();
  if (Number.isNaN(then)) return null;
  const days = Math.floor((Date.now() - then) / 86400000);
  return days >= 0 ? days : null;
};

export default function ModerationDashboard() {
  // Each read keeps its own error, so a failed one never shows as "Queue is clear."
  const [queue, setQueue] = useState({ reports: [], counts: [], hasMore: false, error: '' });
  const [log, setLog] = useState({ actions: [], error: '' });
  // The window the console is asking the server for.
  const windowRef = useRef(LIST_LIMIT);
  // Loading MORE is neither loading nor refreshing: it must not blank the screen and its
  // failure is about the next page, not about the rows already up.
  const [more, setMore] = useState({ busy: false, error: '' });
  const [showEvidence, setShowEvidence] = useState(false);
  const showEvidenceRef = useRef(false);
  // reportId -> the optional reason typed for that card, sent with whichever
  // action is clicked and stored verbatim in the audit log.
  const [reasons, setReasons] = useState({});
  const [loading, setLoading] = useState(true);
  // The first load owns the blank screen; every later one keeps the queue up.
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState(null);
  // The last action's side effect, in one sentence.
  const [note, setNote] = useState('');
  const [images, setImages] = useState({});
  // reportId -> { status: 'loading' | 'ready' | 'error', text, clipped, totalLength,
  // error } Same keying, same reason, same shape as `images` above.
  const [texts, setTexts] = useState({});
  // The venue claims waiting on a human, which nothing rendered anywhere.
  const [venues, setVenues] = useState({ list: [], error: '' });
  // profileId -> the optional reason typed for that claim, sent with whichever decision
  // is clicked and stored verbatim in moderation_actions.
  const [venueReasons, setVenueReasons] = useState({});
  const [venueBusyId, setVenueBusyId] = useState(null);
  // profileId -> the server's own refusal.
  const [venueErrors, setVenueErrors] = useState({});
  const [venueNote, setVenueNote] = useState('');
  // Claims nobody has asked about are collapsed.
  const [showUnrequested, setShowUnrequested] = useState(false);
  // The plans started on the website that no account has kept.
  const [webPlans, setWebPlans] = useState({ list: [], error: '' });
  const [webPlanReasons, setWebPlanReasons] = useState({});
  const [webPlanBusyId, setWebPlanBusyId] = useState(null);
  // plan id -> the server's own refusal.
  const [webPlanErrors, setWebPlanErrors] = useState({});
  const [webPlanNote, setWebPlanNote] = useState('');

  // Shared by load and loadMore, so both reads free the same way.
  const pruneEvidence = useCallback((reports) => {
    const live = new Set(reports.map((row) => String(row.id)));
    const prune = (prev) => {
      const keys = Object.keys(prev).filter((k) => !live.has(k));
      if (keys.length === 0) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    };
    setImages(prune);
    setTexts(prune);
    setReasons(prune);
  }, []);

  const loadLog = useCallback(async () => {
    try {
      const a = await adminFetch(`/api/admin/moderation-actions${showEvidenceRef.current ? '?include_evidence=true' : ''}`);
      if (!Array.isArray(a.actions)) {
        throw new Error('The audit log came back in a shape this console does not understand. Reload the page.');
      }
      setLog({ actions: a.actions, error: '' });
    } catch (e) { setLog((p) => ({ ...p, error: e.message || 'The audit log could not be loaded.' })); }
  }, []);

  // The venue claims, alone, for the same reason: three endpoints, and one being down
  // says nothing about the other two.
  const loadVenues = useCallback(async () => {
    try {
      const v = await adminFetch('/api/admin/venues/unverified');
      if (!Array.isArray(v.venues)) {
        throw new Error('The venue queue came back in a shape this console does not understand. Reload the page.');
      }
      setVenues({ list: v.venues, error: '' });
      // Typed-but-unsent reasons and stale refusals belong to claims that are still on
      // the screen.
      const live = new Set(v.venues.map((row) => String(row.id)));
      const prune = (prev) => {
        const keys = Object.keys(prev).filter((k) => !live.has(k));
        if (keys.length === 0) return prev;
        const next = { ...prev };
        for (const k of keys) delete next[k];
        return next;
      };
      setVenueReasons(prune);
      setVenueErrors(prune);
    } catch (e) {
      setVenues((p) => ({ ...p, error: e.message || 'The venue verification queue could not be loaded.' }));
    }
  }, []);

  const loadWebPlans = useCallback(async () => {
    try {
      const w = await adminFetch('/api/admin/web-plans');
      if (!Array.isArray(w.plans)) {
        throw new Error('The website plans came back in a shape this console does not understand. Reload the page.');
      }
      setWebPlans({ list: w.plans, error: '' });
      setWebPlanReasons(keepListed(w.plans));
      setWebPlanErrors(keepListed(w.plans));
    } catch (e) {
      setWebPlans((p) => ({ ...p, error: e.message || 'The plans started on the website could not be loaded.' }));
    }
  }, []);

  const load = useCallback(async ({ background = false } = {}) => {
    if (background) setRefreshing(true); else setLoading(true);
    try {
      // `|| []` on its own turned a malformed 200 into "Queue is clear." A
      // proxy, a gzip failure or a redirect to an HTML error page all arrive as
      // a 200 whose body adminFetch reduces to {}, and the most reassuring
      // sentence on a moderation console is the one it must never say by
      // accident. Same rule the strip view in routes/venueDashboard.js was
      // fixed for: an upstream failure is not an empty result set.
      try {
        const limit = windowRef.current;
        const r = await adminFetch(`/api/admin/reports?limit=${limit}`);
        if (!Array.isArray(r.reports) || !Array.isArray(r.counts)) {
          throw new Error('The queue came back in a shape this console does not understand. Reload the page.');
        }
        // A server from before pagination sends no hasMore.
        const hasMore = typeof r.hasMore === 'boolean' ? r.hasMore : r.reports.length >= limit;
        setQueue({ reports: r.reports, counts: r.counts, hasMore, error: '' });
        pruneEvidence(r.reports);
        // The rows and counts are deliberately NOT cleared on a failure: a moderator half
        // way through a queue should not lose it to one dropped request.
      } catch (e) { setQueue((p) => ({ ...p, error: e.message || 'The queue could not be loaded.' })); }

      // Deliberately not chained off the queue read: they are separate endpoints and one
      // being down says nothing about the others.
      await Promise.all([loadLog(), loadVenues(), loadWebPlans()]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [loadLog, loadVenues, loadWebPlans, pruneEvidence]);

  useEffect(() => { load(); }, [load]);

  // Load more = grow the window and re-read it whole.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden || loading || refreshing) return;
      load({ background: true });
    }, 60000);
    return () => clearInterval(t);
  }, [load, loading, refreshing]);

  // And the live signal: a report filed while this page is open refreshes the queue the
  // moment it lands, instead of on the next tick of the poll above.
  useEffect(() => {
    connectSocket();
    return onModerationReport(() => {
      if (document.hidden) return;
      load({ background: true });
    });
  }, [load]);

  const loadMore = async () => {
    if (more.busy) return;
    setMore({ busy: true, error: '' });
    try {
      const limit = Math.min(windowRef.current + LIST_LIMIT, WINDOW_MAX);
      const r = await adminFetch(`/api/admin/reports?limit=${limit}`);
      if (!Array.isArray(r.reports) || !Array.isArray(r.counts)) {
        throw new Error('The queue came back in a shape this console does not understand. Reload the page.');
      }
      // The window only grows once the read it asked for has succeeded, so a
      // failed Load more leaves the next refresh asking for what is on screen.
      windowRef.current = limit;
      const hasMore = typeof r.hasMore === 'boolean' ? r.hasMore : r.reports.length >= limit;
      setQueue({ reports: r.reports, counts: r.counts, hasMore, error: '' });
      pruneEvidence(r.reports);
      setMore({ busy: false, error: '' });
    } catch (e) {
      // This failure is about the NEXT rows, not the ones on screen, so it
      // renders beside the button and never as the queue banner.
      setMore({ busy: false, error: e.message || 'More reports could not be loaded.' });
    }
  };

  const toggleEvidence = async () => {
    const next = !showEvidenceRef.current;
    showEvidenceRef.current = next;
    setShowEvidence(next);
    await loadLog();
  };

  // The picture, on demand and one report at a time.
  const toggleImage = async (report) => {
    const cur = images[report.id];
    if (cur && cur.status === 'loading') return;
    if (cur && cur.status === 'ready' && cur.renderFailed) {
      // A picture that failed to paint has to stay retryable.
      setImages((p) => ({ ...p, [report.id]: { ...cur, renderFailed: false, attempt: (cur.attempt || 0) + 1 } }));
      return;
    }
    if (cur && cur.status === 'ready') {
      // Closing a fetched image drops the bytes rather than parking them.
      setImages((p) => {
        const next = { ...p };
        if (report.content_image_deferred) delete next[report.id];
        else next[report.id] = { ...cur, status: 'collapsed' };
        return next;
      });
      return;
    }
    if (cur && cur.status === 'collapsed') {
      setImages((p) => ({ ...p, [report.id]: { ...cur, status: 'ready', renderFailed: false } }));
      return;
    }
    // Not deferred means the list already carried the url, so there is nothing to fetch.
    if (!report.content_image_deferred && report.content_image_url) {
      setImages((p) => ({ ...p, [report.id]: { status: 'ready', url: report.content_image_url } }));
      return;
    }
    setImages((p) => ({ ...p, [report.id]: { status: 'loading' } }));
    try {
      const data = await adminFetch(`/api/admin/reports/${report.id}/image`);
      if (!data || !data.imageUrl) throw new Error('The server returned no image for this report.');
      setImages((p) => ({ ...p, [report.id]: { status: 'ready', url: data.imageUrl } }));
    } catch (e) {
      // The server's own wording is worth keeping: "That content no longer
      // exists. Dismiss the report instead." names the next action.
      setImages((p) => ({ ...p, [report.id]: { status: 'error', error: e.message } }));
    }
  };

  // The rest of the words, on demand and one report at a time.
  const toggleText = async (report) => {
    const cur = texts[report.id];
    if (cur && cur.status === 'loading') return;
    if (cur && cur.status === 'ready') {
      // Nothing is cached to fall back on — unlike an image url, the full text is never
      // carried by the list — so there is no 'collapsed' state to keep.
      setTexts((p) => {
        const next = { ...p };
        delete next[report.id];
        return next;
      });
      return;
    }
    setTexts((p) => ({ ...p, [report.id]: { status: 'loading' } }));
    try {
      const data = await adminFetch(`/api/admin/reports/${report.id}/content`);
      // A 200 with no text is still a failure to show anything, and rendering
      // an empty box under a button that just said "loading" explains nothing.
      if (!data || typeof data.text !== 'string' || data.text === '') {
        throw new Error('The server returned no text for this report.');
      }
      setTexts((p) => ({
        ...p,
        [report.id]: {
          status: 'ready',
          text: data.text,
          // The server caps what it will serve and says so; the console repeats
          // it rather than trailing off the way the 280-character excerpt did.
          clipped: !!data.clipped,
          totalLength: Number(data.totalLength) || data.text.length,
        },
      }));
    } catch (e) {
      // The server's own wording again: "That content no longer exists. Dismiss
      // the report instead." names the next action.
      setTexts((p) => ({ ...p, [report.id]: { status: 'error', error: e.message } }));
    }
  };

  const markImageBroken = (reportId) => {
    setImages((p) => (p[reportId] ? { ...p, [reportId]: { ...p[reportId], renderFailed: true } } : p));
  };

  const act = async (report, action) => {
    const noun = lowerLabel(report.content_type);
    const labels = {
      hide: `Hide this ${noun}`, ban: `Ban ${report.reported_user_name || 'this user'}`,
      dismiss: 'Dismiss this report', unban: `Unban ${report.reported_user_name || 'this user'}`,
      // Says what actually happens. A warning is an email to the account, not a
      // silent flag, and a moderator should know that before they send one.
      warn: `Email a warning to ${report.reported_user_name || 'this user'}`,
      // The confirm on the one screen that performs takedowns should not describe a wider
      // reversal than the one it is about to run.
      unhide: `Put this ${noun} back`,
    };
    if (!window.confirm(`${labels[action]}?`)) return;
    setBusyId(report.id);
    try {
      // The optional reason rides with WHICHEVER action is clicked.
      const reason = (own(reasons, report.id) || '').trim();
      const result = await adminFetch(`/api/admin/reports/${report.id}`, {
        method: 'PUT',
        body: JSON.stringify(reason ? { action, reason } : { action }),
      });
      // A takedown closes every other open report about the same content, in the same
      // transaction.
      const swept = Number(result && result.alsoResolved) || 0;
      // A sentence for EVERY action, not only the sweep.
      const did = {
        hide: 'Content hidden.',
        unhide: 'Content restored.',
        warn: 'Warning sent.',
        ban: 'User banned.',
        unban: 'User unbanned.',
        dismiss: 'Report dismissed.',
      }[action] || 'Done.';
      setNote(swept > 0
        ? `${did} ${swept} other ${swept === 1 ? 'report' : 'reports'} about the same content ${swept === 1 ? 'was' : 'were'} closed with it.`
        : did);
      // Sent and recorded; a stale draft must not attach itself to the NEXT
      // action on this card.
      setReasons((p) => {
        if (!Object.prototype.hasOwnProperty.call(p, String(report.id))) return p;
        const next = { ...p };
        delete next[report.id];
        return next;
      });
      await load({ background: true });
    } catch (e) {
      setNote('');
      alert(e.message);
      // A refusal is news about the world, not just about the click.
      await load({ background: true });
    } finally { setBusyId(null); }
  };

  // Verify a claim, or decline the request for one.
  const decideVenue = async (venue, verified) => {
    const name = venue.business_name || 'this venue';
    const question = verified
      ? `Verify ${name} as the owner of this listing?`
      : `Decline the verification request from ${name}?`;
    if (!window.confirm(question)) return;
    setVenueBusyId(venue.id);
    setVenueErrors((p) => {
      if (!Object.prototype.hasOwnProperty.call(p, String(venue.id))) return p;
      const next = { ...p };
      delete next[venue.id];
      return next;
    });
    try {
      const reason = (own(venueReasons, venue.id) || '').trim();
      // The place this card showed, which is the place the admin checked.
      const body = { verified, googlePlaceId: venue.google_place_id ?? null };
      if (reason) body.reason = reason;
      await adminFetch(`/api/admin/venues/${venue.id}/verify`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      setVenueNote(verified
        ? `${name} is verified. The badge, promotions and review replies are on for that account.`
        : `The request from ${name} is closed. The claim stays unverified and the owner can ask again.`);
    } catch (e) {
      setVenueNote('');
      // names both the conflict and the next step, and no shorter sentence does.
      setVenueErrors((p) => ({ ...p, [venue.id]: e.message || 'That decision could not be applied.' }));
    } finally {
      setVenueBusyId(null);
      await loadVenues();
    }
  };

  const takeDownWebPlan = async (plan) => {
    if (!window.confirm(`Take down ${plan.title || 'this plan'}? Its link will stop working.`)) return;
    setWebPlanBusyId(plan.id);
    setWebPlanErrors((p) => {
      if (!Object.prototype.hasOwnProperty.call(p, String(plan.id))) return p;
      const next = { ...p };
      delete next[plan.id];
      return next;
    });
    try {
      const reason = (own(webPlanReasons, plan.id) || '').trim();
      await adminFetch(`/api/admin/web-plans/${encodeURIComponent(plan.id)}/takedown`, {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      });
      setWebPlanNote('Plan taken down. Its link no longer works.');
      setWebPlans((p) => ({ ...p, list: p.list.filter((row) => row.id !== plan.id) }));
      // The takedown is a row in the audit log too.
      await Promise.all([loadWebPlans(), loadLog()]);
    } catch (e) {
      setWebPlanNote('');
      // The row and the server's sentence stay up until the next refresh.
      setWebPlanErrors((p) => ({ ...p, [plan.id]: e.message || 'That plan could not be taken down.' }));
    } finally {
      setWebPlanBusyId(null);
    }
  };

  const countOf = (s) => (queue.counts.find((c) => c.status === s) || {}).count || 0;
  const venuesRequested = venues.list.filter((v) => v.verification_requested_at);
  const venuesUnrequested = venues.list.filter((v) => !v.verification_requested_at);
  const webPlansUp = webPlans.list.filter((p) => !webPlanIsDown(p));

  return (
    <div style={S.page}>
      <div style={S.wrap}>
        <h1 style={S.h1}>Moderation</h1>
        {typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true ? (
          // In the native shell this page IS the app's WebView, navigated here by a
          // report notification tap or the dashboard's console button.
          <p style={{ margin: '0 0 10px' }}>
            <a href="/" style={{ color: '#6cb8ff', fontSize: 14, textDecoration: 'none' }}>&larr; Back to Flock</a>
          </p>
        ) : null}
        <div style={S.toolbar}>
          {/* hit44: a 44px finger box over text that measured 66 by 21. */}
          <button
            className="hit44"
            onClick={() => load({ background: true })}
            disabled={refreshing}
            style={{ ...S.refresh, opacity: (loading || refreshing) ? 0.6 : 1, cursor: (loading || refreshing) ? 'progress' : 'pointer' }}
          >
            {Icons.repeat('currentColor', 14)} {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {Array.from(new Set([queue.error, log.error, venues.error, webPlans.error].filter(Boolean))).map((m) => (
          <div key={m} style={S.err} role="alert">
            {m}{needsSignIn(m) ? '. Sign in to the app at flockcorp.com/app as the admin account, then reload this page.' : ''}
          </div>
        ))}

        <div style={S.counts}>
          <Badge label="Open" value={countOf('open')} color="#e5484d" />
          {/* Nothing writes it today, so the badge appears only when the number is real
              rather than parking a permanent zero on the header. */}
          {countOf('under_review') > 0 ? <Badge label="Under review" value={countOf('under_review')} color="#f5a623" /> : null}
          <Badge label="Resolved" value={countOf('resolved')} color="#30a46c" />
          <Badge label="Dismissed" value={countOf('dismissed')} color="#7c7c87" />
          {/* Venue claims are not reports and this row is otherwise about reports, so the
              badge appears only when a real number is waiting. */}
          {venuesRequested.length > 0 ? <Badge label="Venues waiting" value={venuesRequested.length} color="#f5a623" /> : null}
        </div>
        {/* Counts survive a failed refresh so the header does not flash to zero, which
            means they can be older than the screen implies. */}
        {queue.error && queue.counts.length > 0 ? (
          <p style={{ ...S.dimSmall, margin: '8px 0 0' }}>These numbers are from the last load that worked, not from now.</p>
        ) : null}

        {note ? <div style={S.note} role="status">{note}</div> : null}

        {loading ? <p style={S.dim}>Loading…</p> : (
          <>
            <h2 style={S.h2}>Reports</h2>
            {/* "Queue is clear." is the most reassuring sentence on this
                screen, so it is never printed over a failed load. An empty list
                and an unread list look identical, and only one of them means
                there is nothing to do. */}
            {queue.reports.length === 0 ? (
              <p style={S.dim}>{queue.error ? 'The queue could not be loaded, so this is not a count of anything.' : 'Queue is clear.'}</p>
            ) : (
              <div style={S.list}>
                {queue.reports.map((r) => {
                  const unhandled = !!own(UNHANDLED_STATUS, r.status);
                  // Each button is gated on whether the SERVER can honour it and whether
                  // it would change anything — not on the report still being open.
                  const takedownable = !!own(HIDEABLE, r.content_type) && !!r.content_id
                    && !r.content_missing && !r.content_preserved;
                  // A guest answer retired because its person joined the plan
                  // (content_retired) is hidden and no moderator hid it.
                  const canHide = takedownable && (!r.content_is_hidden || !!r.content_retired);
                  // Un-hide matters most after the fact: a mistaken takedown is
                  // discovered once the report is already resolved.
                  const canRestore = takedownable && !!r.content_is_hidden && !r.content_retired;
                  const canBan = !!r.reported_user_id;
                  // Dismissing something already finished changes nothing but the word on
                  // the row, so it stays with the unhandled reports.
                  const canWarn = canBan && !r.reported_user_banned && r.reported_user_mailable !== false;
                  const childSafety = isChildSafety(r);
                  const showActions = canHide || canRestore || canBan || unhandled;
                  return (
                  <div key={r.id} style={{ ...S.card, opacity: unhandled ? 1 : 0.7 }}>
                    <div style={S.cardTop}>
                      <span style={S.reason}>{own(REASON_LABEL, r.reason) || r.reason}</span>
                      <span style={S.type}>{typeLabel(r.content_type)}{r.content_id ? ` #${r.content_id}` : ''}</span>
                      {childSafety ? <span style={S.childTag}>CHILD SAFETY</span> : null}
                      <span style={{ ...S.status, color: unhandled ? '#e5484d' : '#7c7c87' }}>{String(r.status || '').replace(/_/g, ' ')}</span>
                    </div>
                    <div style={S.meta}>
                      Reported user: <b>{r.reported_user_name || '—'}</b>
                      {r.reported_user_banned ? <span style={S.banned}>BANNED</span> : null}
                      {'  ·  '}reporter: {r.reporter_name || '—'}{'  ·  '}{fmt(r.created_at)}
                      {reportAge(r.created_at)}
                    </div>
                    <ReportRecord report={r} unhandled={unhandled} />
                    {r.details ? <div style={S.details}>Reporter wrote: “{r.details}”</div> : null}

                    <ReportedContent
                      report={r}
                      image={images[r.id]}
                      onToggleImage={() => toggleImage(r)}
                      onImageBroken={() => markImageBroken(r.id)}
                      text={texts[r.id]}
                      onToggleText={() => toggleText(r)}
                    />

                    {showActions && (
                      <>
                        {/* The one thing on this card that has to be read BEFORE a button
                            is pressed, so it sits directly above the buttons rather than
                            in the header. */}
                        {childSafety ? (
                          <div style={S.childNotice} role="note">
                            <b>Preserve the evidence before you act.</b> This report may carry a legal
                            reporting duty. Export the rows and file the CyberTipline report first, then
                            hide and ban. Closing a report also releases the holds that stop reported
                            stories and venue rows from being deleted. The steps are in
                            MODERATION-LEGAL.md in the repository root.
                            {/* The server answers "under 18" and never sends a date of
                                birth. */}
                            {r.reported_user_is_minor || r.reporter_is_minor ? (
                              <div style={{ marginTop: 6 }}>
                                <b>
                                  {r.reported_user_is_minor && r.reporter_is_minor
                                    ? 'Both accounts on this report are under 18.'
                                    : r.reported_user_is_minor
                                      ? 'The reported account is under 18.'
                                      : 'The account that filed this report is under 18.'}
                                </b>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                        {/* maxLength matches that server cap so the console cannot
                            compose a reason the server will refuse. */}
                        <input
                          value={own(reasons, r.id) || ''}
                          onChange={(e) => { const v = e.target.value; setReasons((p) => ({ ...p, [r.id]: v })); }}
                          disabled={busyId === r.id}
                          maxLength={1000}
                          placeholder="Reason (optional)"
                          aria-label="Reason for actions on this report"
                          style={S.reasonInput}
                        />
                      <div style={S.actions}>
                        {canHide ? (
                          <button className="hit44" disabled={busyId === r.id} onClick={() => act(r, 'hide')} style={S.btnHide}>Hide content</button>
                        ) : null}
                        {canRestore ? (
                          <button className="hit44" disabled={busyId === r.id} onClick={() => act(r, 'unhide')} style={S.btn}>Restore content</button>
                        ) : null}
                        {canWarn ? (
                          <button className="hit44" disabled={busyId === r.id} onClick={() => act(r, 'warn')} style={S.btn}>Warn user</button>
                        ) : null}
                        {canBan ? (
                          r.reported_user_banned
                            ? <button className="hit44" disabled={busyId === r.id} onClick={() => act(r, 'unban')} style={S.btn}>Unban user</button>
                            : <button className="hit44" disabled={busyId === r.id} onClick={() => act(r, 'ban')} style={S.btnBan}>Ban user</button>
                        ) : null}
                        {unhandled ? <button className="hit44" disabled={busyId === r.id} onClick={() => act(r, 'dismiss')} style={S.btn}>Dismiss</button> : null}
                      </div>
                      </>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
            {queue.hasMore ? (
              <div style={S.moreBlock}>
                <p style={{ ...S.dimSmall, margin: 0 }}>
                  {`Showing ${queue.reports.length} reports, oldest unhandled first. The counts above are of the whole table.`}
                </p>
                {more.error ? <div style={S.imgErr} role="alert">{more.error}</div> : null}
                {queue.reports.length >= WINDOW_MAX ? (
                  <p style={{ ...S.dimSmall, margin: 0 }}>
                    {`This console shows at most ${WINDOW_MAX} reports at once. Act on these and refresh to pull the next oldest forward.`}
                  </p>
                ) : (
                  <button onClick={loadMore} disabled={more.busy} style={S.imgBtn}>
                    {more.busy ? 'Loading more…' : `Load ${LIST_LIMIT} more`}
                  </button>
                )}
              </div>
            ) : null}

            <h2 style={S.h2}>Venue verification</h2>
            {venueNote ? <div style={S.note} role="status">{venueNote}</div> : null}
            {venues.list.length === 0 ? (
              // Same rule as "Queue is clear.": an empty list and an unread
              // list look identical, and only one of them means there is
              // nothing to do.
              <p style={S.dim}>
                {venues.error
                  ? 'The venue queue could not be loaded, so this is not a count of anything.'
                  : 'No venue claims are waiting.'}
              </p>
            ) : (
              <div style={S.list}>
                {venuesRequested.length === 0 ? (
                  <p style={{ ...S.dim, margin: 0 }}>Nobody has asked to be verified.</p>
                ) : venuesRequested.map((v) => (
                  <VenueClaim
                    key={v.id}
                    venue={v}
                    busy={venueBusyId === v.id}
                    error={own(venueErrors, v.id)}
                    reason={own(venueReasons, v.id) || ''}
                    onReason={(value) => setVenueReasons((p) => ({ ...p, [v.id]: value }))}
                    onDecide={(verified) => decideVenue(v, verified)}
                  />
                ))}
                {venuesUnrequested.length > 0 ? (
                  <div style={S.moreBlock}>
                    <button onClick={() => setShowUnrequested((s) => !s)} style={S.imgBtn}>
                      {showUnrequested
                        ? 'Hide the claims nobody has asked about'
                        : `Show ${venuesUnrequested.length} ${venuesUnrequested.length === 1 ? 'claim' : 'claims'} nobody has asked about`}
                    </button>
                    {showUnrequested ? (
                      <>
                        {venuesUnrequested.map((v) => (
                          <VenueClaim
                            key={v.id}
                            venue={v}
                            busy={venueBusyId === v.id}
                            error={own(venueErrors, v.id)}
                            reason={own(venueReasons, v.id) || ''}
                            onReason={(value) => setVenueReasons((p) => ({ ...p, [v.id]: value }))}
                            onDecide={(verified) => decideVenue(v, verified)}
                          />
                        ))}
                      </>
                    ) : null}
                  </div>
                ) : null}
                {venues.list.length >= VENUE_LIST_LIMIT ? (
                  <p style={{ ...S.dimSmall, margin: 0 }}>
                    {`The server sends at most ${VENUE_LIST_LIMIT} unverified claims, requested ones first. Decide these and refresh to pull the next forward.`}
                  </p>
                ) : null}
              </div>
            )}

            <h2 style={S.h2}>Plans started on the website</h2>
            {webPlanNote ? <div style={S.note} role="status">{webPlanNote}</div> : null}
            {webPlansUp.length === 0 ? (
              <p style={S.dim}>
                {webPlans.error
                  ? 'The website plans could not be loaded, so this is not a count of anything.'
                  : 'No plans from the website are up.'}
              </p>
            ) : (
              <div style={S.list}>
                {webPlansUp.map((p) => (
                  <WebPlan
                    key={p.id}
                    plan={p}
                    busy={webPlanBusyId === p.id}
                    error={own(webPlanErrors, p.id)}
                    reason={own(webPlanReasons, p.id) || ''}
                    onReason={(value) => setWebPlanReasons((prev) => ({ ...prev, [p.id]: value }))}
                    onTakeDown={() => takeDownWebPlan(p)}
                  />
                ))}
                {webPlans.list.length >= WEB_PLAN_LIST_LIMIT ? (
                  <p style={{ ...S.dimSmall, margin: 0 }}>
                    {`The server sends at most ${WEB_PLAN_LIST_LIMIT} plans, newest first. Older ones are not on this screen.`}
                  </p>
                ) : null}
              </div>
            )}

            <h2 style={S.h2}>
              Audit log
              {/* hit44, because the words alone measured 125 by 20. */}
              <button className="hit44" onClick={toggleEvidence} style={S.evidenceToggle}>
                {showEvidence ? 'Hide evidence access' : 'Show evidence access'}
              </button>
            </h2>
            {log.actions.length === 0 ? (
              <p style={S.dim}>{log.error ? 'The audit log could not be loaded.' : 'No actions yet.'}</p>
            ) : (
              <>
                <div style={S.log}>
                  {log.actions.map((a) => {
                    // Dimmer row, its own tag, and the reason ('image' or 'full text',
                    // written by the server) folded into a sentence instead of rendered
                    // as if a moderator wrote it.
                    const isAccess = a.action === 'evidence_viewed';
                    return (
                      <div key={a.id} style={isAccess ? { ...S.logRow, ...S.logRowAccess } : S.logRow}>
                        <b>{actionLabel(a.action)}</b>
                        {isAccess ? <span style={S.accessTag}>ACCESS</span> : null}
                        {a.target_user_name ? ` → ${a.target_user_name}` : ''}
                        {a.content_type ? `  (${typeLabel(a.content_type)}${a.content_id ? ` #${a.content_id}` : ''})` : ''}
                        <span style={S.logMeta}>  by {a.moderator_name || '—'} · {fmt(a.created_at)}</span>
                        {a.reason ? (
                          <div style={S.logReason}>
                            {isAccess ? `Opened the ${a.reason}.` : a.reason}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                {log.actions.length >= LIST_LIMIT ? (
                  <p style={{ ...S.dimSmall, margin: '8px 0 0' }}>
                    {`The last ${LIST_LIMIT} actions. Older ones are in moderation_actions and are not served to this screen.`}
                  </p>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// How many people are waiting on this?
function ReportRecord({ report: r, unhandled }) {
  const dup = Number(r.content_open_reports) || 0;
  const prior = Number(r.user_total_reports) || 0;
  const lastAction = r.user_last_action
    ? (own(PRIOR_ACTION_LABEL, r.user_last_action) || actionLabel(r.user_last_action))
    : '';
  const handled = !unhandled && r.handled_by_name;
  if (dup < 2 && prior === 0 && !lastAction && !handled) return null;
  return (
    <div style={S.record}>
      {dup >= 2 ? (
        <div><b>{dup} people</b> have reported this same {lowerLabel(r.content_type)}. Hiding it closes the rest.</div>
      ) : null}
      {prior > 0 ? (
        <div>
          {prior} earlier {prior === 1 ? 'report' : 'reports'} against this account
          {lastAction ? `. Last time we ${lastAction}${r.user_last_action_at ? ` on ${fmt(r.user_last_action_at)}` : ''}.` : '.'}
        </div>
      ) : lastAction ? (
        <div>{`Last time we ${lastAction}${r.user_last_action_at ? ` on ${fmt(r.user_last_action_at)}` : ''}.`}</div>
      ) : null}
      {handled ? <div>Already handled by {r.handled_by_name}{r.resolved_at ? ` on ${fmt(r.resolved_at)}` : ''}.</div> : null}
    </div>
  );
}

// The evidence half of the card.
function ReportedContent({ report: r, image, onToggleImage, onImageBroken, text, onToggleText }) {
  const label = lowerLabel(r.content_type);
  const gone = !!r.content_missing;
  const empty = !gone && !r.content_excerpt && !r.content_has_image && !r.content_created_at;
  // The "open in a new tab" link twenty lines down is gated on `^https?:` so it can never
  // be a dead link; nothing gated the src, so any scheme at all reached it.
  const SAFE_IMG = /^(?:https?:\/\/|data:image\/(?:png|jpeg|jpg|gif|webp);base64,)/i;
  const ready = !!(image && image.status === 'ready');
  const badScheme = ready && !SAFE_IMG.test(image.url || '');
  const showable = ready && !image.renderFailed && !badScheme;
  const expanded = !!(text && text.status === 'ready');

  return (
    <div style={S.content}>
      <div style={S.contentHead}>
        <span>Reported {label}</span>
        {r.content_created_at ? <span>· posted {fmt(r.content_created_at)}</span> : null}
        {/* A moderator's takedown. A guest answer retired because its
            person joined the plan is hidden too, and nobody took it down. */}
        {r.content_is_hidden && !r.content_retired ? <span style={S.hiddenTag}>HIDDEN</span> : null}
      </div>

      {r.content_preserved ? (
        // Said plainly, because the missing Hide button needs a reason.
        <div style={S.dimSmall}>The plan this was in has been deleted. This is the copy kept for review, and nobody else can see it. It is deleted 7 days after the last report about it is closed, so save it first if it has to be kept.</div>
      ) : null}

      {gone ? (
        <div style={S.dimSmall}>That content no longer exists. Dismiss the report.</div>
      ) : empty ? (
        // The queue's LATERAL found no row.
        <div style={S.dimSmall}>
          {r.content_type === 'profile' && r.reported_user_id
            ? 'That account is no longer in the database.'
            : 'This report names no content, so there is nothing to show or take down.'}
        </div>
      ) : (
        <>
          {r.content_excerpt ? (
            <>
              {/* Nothing is withheld: the box scrolls. */}
              <div style={expanded ? { ...S.excerpt, ...S.excerptFull } : S.excerpt}>
                {expanded ? text.text : r.content_excerpt}
                {(expanded ? text.clipped : !!r.content_excerpt_clipped) ? <span style={S.clip}>…</span> : null}
              </div>

              {r.content_excerpt_clipped ? (
                <div style={S.textBlock}>
                  {text && text.status === 'error' ? (
                    <div style={S.imgErr}>{text.error || 'The rest of the text could not be loaded.'}</div>
                  ) : null}

                  {expanded && text.clipped ? (
                    // The number is read back off the response, so it cannot drift from
                    // the server's own cap.
                    <div style={S.dimSmall}>
                      {`Showing the first ${text.text.length.toLocaleString('en-US')} of ${text.totalLength.toLocaleString('en-US')} characters. That is the most the server will serve for one report.`}
                    </div>
                  ) : null}

                  {/* One control, always present, whatever state the text is
                      in — same rule as the image button below. */}
                  {text && text.status === 'loading' ? (
                    <span style={S.dimSmall}>Loading the full text…</span>
                  ) : (
                    <button onClick={onToggleText} style={S.imgBtn}>
                      {expanded ? 'Show less'
                        : (text && text.status === 'error') ? 'Try again'
                        : 'Show the full text'}
                    </button>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            <div style={S.dimSmall}>{r.content_has_image ? 'No text. Image only.' : 'No text on this item.'}</div>
          )}

          {r.content_has_image ? (
            <div style={S.imgBlock}>
              {image && image.status === 'error' ? (
                <div style={S.imgErr}>{image.error || 'The image could not be loaded.'}</div>
              ) : null}

              {ready && (image.renderFailed || badScheme) ? (
                <div style={S.imgErr}>
                  <span>
                    {badScheme
                      ? 'This image is not in a format the console will render.'
                      : 'The image could not be displayed.'}
                  </span>
                  {/* Only an http(s) url can be opened in a tab. */}
                  {/^https?:\/\//i.test(image.url || '') ? (
                    <a href={image.url} target="_blank" rel="noopener noreferrer" style={S.link}>Open it in a new tab</a>
                  ) : null}
                </div>
              ) : null}

              {showable ? (
                <img
                  key={image.attempt || 0}
                  src={image.url}
                  alt={`Reported ${label}`}
                  style={S.img}
                  // data: URLs are unaffected; this costs nothing and closes that.
                  referrerPolicy="no-referrer"
                  onError={onImageBroken}
                />
              ) : null}

              {/* One control, always present, whatever state the image is in. */}
              {image && image.status === 'loading' ? (
                <span style={S.dimSmall}>Loading image…</span>
              ) : (
                <button onClick={onToggleImage} style={S.imgBtn}>
                  {showable ? 'Hide image'
                    : (image && (image.status === 'error' || image.renderFailed)) ? 'Try again'
                    : image ? 'Show image again'
                    : 'Show image'}
                </button>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

// One unverified venue claim, and the decision on it.
function VenueClaim({ venue: v, busy, error, reason, onReason, onDecide }) {
  const requested = !!v.verification_requested_at;
  const waited = requested ? daysWaiting(v.verification_requested_at) : null;
  const linked = !!v.google_place_id;
  return (
    <div style={S.card}>
      <div style={S.cardTop}>
        <span style={S.reason}>{v.business_name || 'Unnamed venue'}</span>
        {requested ? <span style={S.requestedTag}>REQUESTED</span> : null}
        <span style={S.type}>claim #{v.id}</span>
      </div>
      <div style={S.meta}>
        {v.location || 'No address on file'}
        {'  ·  '}owner: {v.email || 'no address on file'}
      </div>
      <div style={{ ...S.dimSmall, marginTop: 2, overflowWrap: 'anywhere' }}>
        {linked ? `Google place ${v.google_place_id}` : 'No Google listing linked'}
        {'  ·  '}claimed {fmt(v.created_at)}
      </div>
      {/* Google's own page for the place id. */}
      {linked ? (
        <div style={{ ...S.dimSmall, marginTop: 2 }}>
          <a
            href={`https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(v.google_place_id)}`}
            target="_blank"
            rel="noopener noreferrer"
            style={S.link}
          >
            See this listing on Google Maps
          </a>
        </div>
      ) : null}
      {requested ? (
        <div style={{ ...S.record, marginTop: 6 }}>
          <div>
            Asked on {fmt(v.verification_requested_at)}
            {waited === null ? '' : waited === 0 ? ', today.' : waited === 1 ? ', one day ago.' : `, ${waited} days ago.`}
          </div>
        </div>
      ) : null}

      {linked ? (
        <>
          <input
            value={reason}
            onChange={(e) => onReason(e.target.value)}
            disabled={busy}
            maxLength={1000}
            placeholder="Reason (optional)"
            aria-label={`Reason for the decision on ${v.business_name || 'this venue'}`}
            style={S.reasonInput}
          />
          {error ? <div style={{ ...S.imgErr, marginTop: 8 }} role="alert">{error}</div> : null}
          <div style={S.actions}>
            <button className="hit44" disabled={busy} onClick={() => onDecide(true)} style={S.btnHide}>Verify</button>
            {/* Declining is only meaningful against a standing request: it clears the
                request and records the decision. */}
            {requested ? (
              <button className="hit44" disabled={busy} onClick={() => onDecide(false)} style={S.btn}>Decline</button>
            ) : null}
          </div>
        </>
      ) : (
        <div style={{ ...S.dimSmall, marginTop: 8 }}>
          This claim names no Google listing, so there is nothing to check ownership against. Link one by hand first.
        </div>
      )}
    </div>
  );
}

// One plan started on the website, and its takedown.
function WebPlan({ plan: p, busy, error, reason, onReason, onTakeDown }) {
  const guests = Number(p.guestCount) || 0;
  const path = typeof p.link === 'string' && WEB_PLAN_PATH.test(p.link) ? p.link : '';
  // The app's own pages are not the website's, so from inside the app the link names the site.
  const inApp = typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;
  return (
    <div style={S.card}>
      <div style={S.cardTop}>
        <span style={{ ...S.reason, overflowWrap: 'anywhere' }}>{p.title || 'Untitled plan'}</span>
        <span style={S.type}>plan #{p.id}</span>
      </div>
      <div style={{ ...S.meta, overflowWrap: 'anywhere' }}>
        {p.placeName || 'No place chosen'}
        {'  ·  '}host: {p.hostName || 'no name given'}
        {'  ·  '}{guests} {guests === 1 ? 'answer' : 'answers'}
      </div>
      <div style={{ ...S.dimSmall, marginTop: 2 }}>
        {p.eventTime ? `for ${fmt(p.eventTime)}` : 'no time set'}
        {'  ·  '}made {fmt(p.createdAt)}
      </div>
      <div style={{ ...S.dimSmall, marginTop: 2 }}>
        {path ? (
          <a href={inApp ? `${SITE_ORIGIN}${path}` : path} target="_blank" rel="noopener noreferrer" style={S.link}>
            Open its page
          </a>
        ) : 'Its link no longer works.'}
      </div>
      <input
        value={reason}
        onChange={(e) => onReason(e.target.value)}
        disabled={busy}
        maxLength={1000}
        placeholder="Reason (optional)"
        aria-label={`Reason for taking down ${p.title || 'this plan'}`}
        style={S.reasonInput}
      />
      {error ? <div style={{ ...S.imgErr, marginTop: 8 }} role="alert">{error}</div> : null}
      <div style={S.actions}>
        <button className="hit44" disabled={busy} onClick={onTakeDown} style={S.btnHide}>Take down</button>
      </div>
    </div>
  );
}

function Badge({ label, value, color }) {
  return (
    <div style={S.badge}>
      <div style={{ ...S.badgeVal, color }}>{value}</div>
      <div style={S.badgeLabel}>{label}</div>
    </div>
  );
}

const S = {
  page: { minHeight: '100vh', background: '#0e0e11', color: '#e7e7ea', fontFamily: "'Hanken Grotesk', -apple-system, system-ui, 'Segoe UI', Roboto, sans-serif" },
  // Between 880 and 920 CSS pixels of viewport that is a horizontally scrolling page on a
  // console that fits comfortably.
  wrap: { maxWidth: 880, margin: '0 auto', padding: '32px 20px 80px', boxSizing: 'border-box' },
  h1: { fontSize: 28, margin: '0 0 4px' },
  h2: { fontSize: 18, margin: '28px 0 12px', color: '#c7c7cd' },
  toolbar: { margin: '0 0 20px' },
  refresh: { background: 'transparent', color: '#6cb8ff', border: 'none', cursor: 'pointer', fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 5, padding: 0, fontFamily: 'inherit' },
  err: { background: '#3a1416', border: '1px solid #e5484d', color: '#ffb3b6', padding: '10px 14px', borderRadius: 10, marginBottom: 16, fontSize: 14 },
  // Wrap plus border-box plus a smaller floor puts it at two rows of two.
  counts: { display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 8 },
  badge: { background: '#17171b', border: '1px solid #25252b', borderRadius: 12, padding: '12px 18px', minWidth: 76, flex: '1 1 auto', boxSizing: 'border-box', textAlign: 'center' },
  badgeVal: { fontSize: 24, fontWeight: 700 },
  badgeLabel: { fontSize: 12, color: '#8a8a93', marginTop: 2 },
  dim: { color: '#7c7c87' },
  list: { display: 'flex', flexDirection: 'column', gap: 10 },
  card: { background: '#17171b', border: '1px solid #25252b', borderRadius: 12, padding: 14 },
  cardTop: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 6 },
  reason: { fontWeight: 700 },
  type: { fontSize: 12, color: '#8a8a93', background: '#222228', padding: '2px 8px', borderRadius: 6, overflowWrap: 'anywhere' },
  status: { marginLeft: 'auto', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.5 },
  meta: { fontSize: 13, color: '#9a9aa3' },
  banned: { color: '#e5484d', fontWeight: 700, marginLeft: 6, fontSize: 11 },
  details: { marginTop: 8, fontSize: 14, color: '#c7c7cd', fontStyle: 'italic' },
  // The account's record. Dimmer than the report itself and above the evidence:
  // it is context for the decision, never the thing being judged.
  record: { marginTop: 6, fontSize: 13, color: '#9a9aa3', display: 'flex', flexDirection: 'column', gap: 2 },
  // Amber, not the takedown steel and not the ban red.
  childTag: { color: '#f5a623', border: '1px solid #7a5a12', borderRadius: 5, padding: '1px 6px', fontSize: 10, letterSpacing: 0.5, fontWeight: 700 },
  // Deliberately NOT the takedown steel, which on this screen means "a state the content
  // is in".
  requestedTag: { color: '#f5a623', border: '1px solid #7a5a12', borderRadius: 5, padding: '1px 6px', fontSize: 10, letterSpacing: 0.5 },
  childNotice: { marginTop: 12, background: '#251c08', border: '1px solid #7a5a12', color: '#f0cf95', borderRadius: 10, padding: '10px 12px', fontSize: 13, lineHeight: 1.45 },
  note: { background: '#12281c', border: '1px solid #2d6a45', color: '#a7e0bf', padding: '10px 14px', borderRadius: 10, margin: '12px 0 0', fontSize: 14 },
  content: { marginTop: 10, background: '#121216', border: '1px solid #24242a', borderRadius: 10, padding: '10px 12px' },
  contentHead: { fontSize: 12, color: '#8a8a93', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  hiddenTag: { color: '#a8cbe8', border: '1px solid #2d5a87', borderRadius: 5, padding: '1px 6px', fontSize: 10, letterSpacing: 0.5 },
  excerpt: { fontSize: 14, color: '#e7e7ea', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  excerptFull: { maxHeight: 360, overflowY: 'auto', paddingRight: 6 },
  clip: { color: '#7c7c87', fontSize: 12, marginLeft: 4 },
  dimSmall: { fontSize: 13, color: '#7c7c87' },
  textBlock: { marginTop: 8, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 },
  imgBlock: { marginTop: 10, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 },
  // border-box so the 1px border is inside the 100% cap. Without it a 320px
  // image in a 320px column is a 322px element.
  img: { width: 320, maxWidth: '100%', maxHeight: 320, boxSizing: 'border-box', objectFit: 'contain', borderRadius: 8, border: '1px solid #25252b', background: '#0a0a0c', display: 'block' },
  imgBtn: { background: '#222228', color: '#c7c7cd', border: '1px solid #33333a', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' },
  imgErr: { fontSize: 13, color: '#ffb3b6', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  link: { color: '#6cb8ff' },
  actions: { display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  btn: { background: '#222228', color: '#e7e7ea', border: '1px solid #33333a', borderRadius: 8, padding: '7px 12px', cursor: 'pointer', fontSize: 13 },
  // Steel, because purple is not in Flock's palette.
  btnHide: { background: '#12283c', color: '#a8cbe8', border: '1px solid #2d5a87', borderRadius: 8, padding: '7px 12px', cursor: 'pointer', fontSize: 13 },
  btnBan: { background: '#3a1416', color: '#ffb3b6', border: '1px solid #e5484d', borderRadius: 8, padding: '7px 12px', cursor: 'pointer', fontSize: 13 },
  log: { display: 'flex', flexDirection: 'column', gap: 6 },
  logRow: { fontSize: 13, color: '#c7c7cd', padding: '6px 10px', background: '#141417', borderRadius: 8 },
  logMeta: { color: '#7c7c87' },
  // An access record must not read like a decision at a glance: dimmer text,
  // a hairline in the takedown steel rather than a new colour.
  logRowAccess: { color: '#8a8a93', background: '#101014', border: '1px solid #1d2b3a' },
  accessTag: { color: '#a8cbe8', border: '1px solid #2d5a87', borderRadius: 5, padding: '1px 6px', fontSize: 10, letterSpacing: 0.5, marginLeft: 6 },
  // The moderator's own words, quoted under the row they explain.
  logReason: { marginTop: 4, color: '#9a9aa3', fontStyle: 'italic', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  evidenceToggle: { marginLeft: 10, background: 'transparent', color: '#6cb8ff', border: 'none', cursor: 'pointer', fontSize: 13, padding: 0, fontFamily: 'inherit', verticalAlign: 1 },
  // 16, not smaller: an input under 16px makes iOS zoom the whole viewport on
  // focus — the same rule the report sheet's details box is held to.
  reasonInput: { marginTop: 10, width: '100%', maxWidth: '100%', boxSizing: 'border-box', background: '#101014', color: '#e7e7ea', border: '1px solid #2a2a31', borderRadius: 8, padding: '7px 10px', fontSize: 16, fontFamily: 'inherit' },
  moreBlock: { marginTop: 10, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 },
};
