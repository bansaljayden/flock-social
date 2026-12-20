// Moderator alerting (A6) — so reports get acted on PROMPTLY (Apple 1.2).
const pool = require('../config/database');
const emailService = require('./emailService');

let pushHelper = null;
try {
  pushHelper = require('./pushHelper');
} catch (err) {
  // Optional, but not silently optional: losing this drops a whole leg.
  console.error(`[MODERATION] pushHelper failed to load (${err.message}). The push leg is off for the life of this process.`);
}

// The address the product already publishes as the way to reach a person (routes/users.js
// BANNED_IDENTITY_MESSAGE, and emailService sends from it).
const MODERATION_INBOX = 'social@flockcorp.com';

// Flock is a "provider" under § 2258E (an electronic communication service
// offered to the public), and the statute has NO size floor: the duty attaches
// at one user. On actual knowledge of apparent child sexual abuse material
// (or enticement / trafficking of a minor — §§ 2251, 2252, 2252A, 2422(b),
// 1591), federal law requires a report to the NCMEC CyberTipline "as soon as
// reasonably possible" and one year of evidence preservation (§ 2258A(h), as
// amended by the REPORT Act, Pub. L. 118-59). Knowing and willful failure to
// report is a federal offense with six-figure fines (§ 2258A(e)).
//
// The full operator runbook — what to actually do when one of these is real —
// is MODERATION-LEGAL.md in the repo root. The alert points at it by name.
const CHILD_SAFETY_REASONS = new Set(['sexual']);
const CHILD_SAFETY_DOC = 'MODERATION-LEGAL.md';

function isChildSafetyReason(reason) {
  return typeof reason === 'string' && CHILD_SAFETY_REASONS.has(reason.trim().toLowerCase());
}

// The Apple placeholder (@apple-signin.invalid) and evicted-squat tombstones
// (@unclaimed.invalid) can never receive mail, and an admin row can hold either.
const { isMailableAddress: isMailable } = emailService;

function configuredRecipients() {
  const raw = String(process.env.MODERATION_ALERT_EMAIL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const good = raw.filter(isMailable);
  const bad = raw.filter((a) => !isMailable(a));
  if (bad.length > 0) {
    console.error(`[MODERATION] MODERATION_ALERT_EMAIL contains ${bad.length} address(es) that cannot receive mail and were ignored: ${bad.join(', ')}`);
  }
  return good;
}

// Case-insensitive dedupe, and a hard ceiling so a misconfigured env var or a
// large admin table cannot turn one report into a hundred Resend calls.
const MAX_RECIPIENTS = 10;
function dedupe(addresses) {
  const seen = new Set();
  const out = [];
  for (const a of addresses) {
    const key = a.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a.trim());
    if (out.length >= MAX_RECIPIENTS) break;
  }
  return out;
}

// Resend quotas are finite and a brigading incident is precisely when the alerting must
// not collapse.
const EMAILS_PER_HOUR = 40;
const emailWindow = { startedAt: 0, count: 0 };

// Child-safety alerts spend from a SEPARATE window with the same ceiling.
const childSafetyEmailWindow = { startedAt: 0, count: 0 };

// `cost` is the number of addresses this alert is about to mail.
function chargeEmailWindow(win, cost = 1, now = Date.now()) {
  const charge = Number.isInteger(cost) && cost > 0 && cost <= MAX_RECIPIENTS ? cost : 1;
  if (now - win.startedAt > 60 * 60 * 1000) {
    win.startedAt = now;
    win.count = 0;
  }
  if (win.count + charge > EMAILS_PER_HOUR) return false;
  win.count += charge;
  return true;
}

function allowAlertEmail(cost = 1, now = Date.now()) {
  return chargeEmailWindow(emailWindow, cost, now);
}

function allowChildSafetyEmail(cost = 1, now = Date.now()) {
  return chargeEmailWindow(childSafetyEmailWindow, cost, now);
}

const { safeSubjectLine: safeSubject, escapeHtml } = emailService;

// A display name has no length of its own anywhere on the report path.
const MAX_LABEL_FIELD = 60;
function labelField(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? '[not text]' : String(v);
  return s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_LABEL_FIELD);
}

// Reason and content type are fixed vocabularies from routes/moderation.js; the reporter
// name is UGC and is escaped.
function alertHtml(report) {
  const link = `${emailService.baseWebUrl()}/admin/moderation`;
  const rows = [
    ['Report', `#${escapeHtml(report.reportId)}`],
    ['Reason', escapeHtml(report.reason || 'not given')],
    ['Content type', escapeHtml(report.content_type || 'not given')],
    ['Reported by', escapeHtml(report.reporter || 'not given')],
  ].map(([k, v]) => `
        <tr>
          <td style="padding: 6px 16px 6px 0; color: #4a5568; font-size: 14px;">${k}</td>
          <td style="padding: 6px 0; color: #0d2847; font-size: 14px; font-weight: 600;">${v}</td>
        </tr>`).join('');

  // The statutory note rides ONLY on child-safety reports.
  const childSafetyNote = isChildSafetyReason(report.reason) ? `
        <p style="font-size: 14px; color: #7b341e; background: #fffaf0; border: 1px solid #f6ad55; border-radius: 8px; padding: 12px 16px; line-height: 1.6; margin: 0 0 24px;">
          This report is in the sexual content category, and Flock users can be minors.
          If the content appears to involve a minor, federal law (18 U.S.C. 2258A) requires
          a report to the NCMEC CyberTipline and one year of evidence preservation.
          Do not delete the content. Follow the steps in ${CHILD_SAFETY_DOC} in the repo root before acting.
        </p>` : '';

  return `
      <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 24px;">
        <h1 style="font-size: 22px; font-weight: 700; color: #0d2847; margin-bottom: 8px;">A new report is in the queue</h1>
        <p style="font-size: 15px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          Someone reported content in Flock. Open the queue to read it and decide.
        </p>
        <table style="border-collapse: collapse; margin-bottom: 24px;">${rows}
        </table>${childSafetyNote}
        <p style="margin: 0 0 24px;">
          <a href="${escapeHtml(link)}" style="display: inline-block; background: #0d2847; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 10px; font-size: 16px; font-weight: 600;">Open the moderation queue</a>
        </p>
        <p style="font-size: 13px; color: #a0aec0; line-height: 1.6;">
          The report text is not in this email on purpose. Read it in the queue.
        </p>
      </div>
    `;
}

// Returns a summary of what each leg actually did. Callers ignore it; the tests
// and the log line do not.
async function alertModerators(io, rawReport = {}) {
  const summary = {
    logged: false,
    admins: 0,
    onlineAdmins: 0,
    emailRecipients: [],
    emailSent: 0,
    emailSkipped: false,
    pushAttempts: 0,
    pushFailures: 0,
    // A push that resolved without going anywhere (Firebase off, admin online, no
    // device).
    pushSkipped: 0,
    adminLookupFailed: false,
    usedFallbackInbox: false,
    childSafety: false,
  };

  // Normalize once, here, and every field below is reading something known.
  const report = (rawReport && typeof rawReport === 'object' && !Array.isArray(rawReport)) ? rawReport : {};
  const reportId = labelField(report.reportId) || 'unknown';
  const label = [
    labelField(report.reason) || 'report',
    labelField(report.content_type),
    report.reporter ? `by ${labelField(report.reporter)}` : '',
  ].filter(Boolean).join(' • ');

  // LEG 1, first and unconditionally.
  console.warn(`[MODERATION] New report #${reportId}: ${label}`);
  summary.logged = true;

  // Emitted here, before any database or network work, for the same reason as the line
  // above: it must survive everything below.
  const childSafety = isChildSafetyReason(report.reason);
  summary.childSafety = childSafety;
  if (childSafety) {
    console.error(
      `[MODERATION][CHILD-SAFETY] report #${reportId} is in the sexual-content category on a 13+ app. ` +
      `If review shows apparent CSAM, 18 U.S.C. 2258A requires a CyberTipline report and one year of evidence preservation. ` +
      `Do not delete the content. Read ${CHILD_SAFETY_DOC} before acting.`
    );
  }

  try {
    // One database round trip for both remaining legs.
    let admins = [];
    try {
      const r = await pool.query("SELECT id, email FROM users WHERE role = 'admin'");
      admins = r.rows || [];
    } catch (dbErr) {
      summary.adminLookupFailed = true;
      console.error(`[MODERATION] report #${reportId}: admin lookup failed (${dbErr.message}). Falling back to the configured alert address.`);
    }
    summary.admins = admins.length;

    // Socket + push Ordered ahead of the mail deliberately.
    const pushes = [];
    for (const a of admins) {
      if (io) {
        io.to(`user:${a.id}`).emit('moderation_report', { reportId: report.reportId, ...report });
        if (pushHelper && pushHelper.isUserOnline && pushHelper.isUserOnline(io, a.id)) {
          summary.onlineAdmins += 1;
        }
      }
      if (pushHelper && pushHelper.pushIfOffline) {
        summary.pushAttempts += 1;
        pushes.push(
          pushHelper
            .pushIfOffline(io, a.id, childSafety ? 'Child safety report' : 'New content report', label, {
              type: 'moderation_report',
              reportId: String(report.reportId || ''),
            })
            .then((r) => { if (r && r.skipped) summary.pushSkipped += 1; })
            .catch((e) => {
              summary.pushFailures += 1;
              console.error(`[MODERATION] report #${reportId}: push to admin ${a.id} FAILED: ${e && e.message ? e.message : e}`);
            })
        );
      }
    }

    // ---- LEG 2: email -----------------------------------------------------
    await Promise.allSettled(pushes);
    const configured = configuredRecipients();
    const adminAddresses = admins.map((a) => a.email).filter(isMailable);
    const wanted = [...configured, ...adminAddresses];
    let recipients = dedupe(wanted);
    // Truncation is a silent no-op for whoever fell off the end, so it is named.
    if (wanted.length > recipients.length && recipients.length === MAX_RECIPIENTS) {
      console.error(`[MODERATION] report #${reportId}: more than ${MAX_RECIPIENTS} alert addresses resolved; only the first ${MAX_RECIPIENTS} were mailed. Use a distribution list in MODERATION_ALERT_EMAIL instead of many admin rows.`);
    }
    if (recipients.length === 0) {
      recipients = [MODERATION_INBOX];
      summary.usedFallbackInbox = true;
      console.error(`[MODERATION] report #${reportId}: MODERATION_ALERT_EMAIL is not set and no admin row has a mailable address, so this alert went to the fallback inbox ${MODERATION_INBOX} instead of to whoever is on duty. Set MODERATION_ALERT_EMAIL on the deployment.`);
    }
    summary.emailRecipients = recipients;

    // The domain is what makes a delivery problem diagnosable; the local part is not.
    const shownRecipients = () => recipients.map(emailService.maskAddress).join(', ');

    if (!process.env.RESEND_API_KEY) {
      summary.emailSkipped = true;
      console.error(`[MODERATION] report #${reportId}: NO EMAIL SENT. RESEND_API_KEY is not set, so the email leg is off and this log line is the only record.`);
    } else if (!(childSafety ? allowChildSafetyEmail : allowAlertEmail)(recipients.length)) {
      summary.emailSkipped = true;
      console.error(`[MODERATION] report #${reportId}: NO EMAIL SENT. The ${EMAILS_PER_HOUR}-email hourly ceiling${childSafety ? ' for child-safety alerts' : ''} would have been crossed by this alert's ${recipients.length} recipient(s), so it was held back. Read the queue at ${emailService.baseWebUrl()}/admin/moderation.`);
    } else {
      // A subject is a header, not a body: a CR/LF in one is header injection.
      const subject = safeSubject(`${childSafety ? 'CHILD SAFETY: ' : ''}New Flock report #${reportId} (${labelField(report.reason) || 'report'})`);
      const html = alertHtml({ ...report, reportId });
      const results = await Promise.all(
        recipients.map((to) => emailService.sendEmail({ to, subject, html }).catch((e) => ({ sent: false, error: e.message })))
      );
      summary.emailSent = results.filter((r) => r && r.sent).length;
      if (summary.emailSent === 0) {
        console.error(`[MODERATION] report #${reportId}: EMAIL FAILED for every recipient (${shownRecipients()}). Nobody was mailed.`);
      }
    }

    // The summary line. This is what makes "nobody was paged" visibly different
    // from "everybody was paged" in the log.
    const mailOutcome = `Email went to ${shownRecipients()}${summary.emailSkipped ? ' (skipped)' : ` (${summary.emailSent} delivered)`}.`;
    if (summary.adminLookupFailed) {
      console.error(`[MODERATION] report #${reportId}: the admin list could not be read, so nothing was emitted to a person in the app. This is a database failure, not a missing setting. ${mailOutcome}`);
    } else if (summary.admins === 0) {
      console.error(`[MODERATION] report #${reportId}: NO ADMIN ACCOUNTS EXIST. Nothing was emitted to a person in the app. Set ADMIN_USER_IDS on the deployment. ${mailOutcome}`);
    } else {
      console.warn(`[MODERATION] report #${reportId} alert: ${summary.admins} admin(s), ${summary.onlineAdmins} connected, email ${summary.emailSkipped ? 'SKIPPED' : `${summary.emailSent}/${recipients.length} delivered`}, push ${summary.pushAttempts - summary.pushFailures - summary.pushSkipped}/${summary.pushAttempts} sent, ${summary.pushSkipped} not sent (online or no device), ${summary.pushFailures} failed.`);
    }
    return summary;
  } catch (err) {
    // The report is already in the log above, so this can only ever lose the
    // notification, never the report.
    console.error(`[MODERATION] report #${reportId}: alerting failed after logging (${err.message}). The report is in the queue; nobody was notified.`);
    return summary;
  }
}

module.exports = {
  alertModerators,
  // Not a test seam. The alert path and the moderation QUEUE have to agree on
  // which reports carry a federal reporting duty, and the queue used to make
  // that decision nowhere at all: a 'sexual' report got a distinct subject line
  // in the mail and rendered in the console as one more row, beside the same
  // Hide and Ban buttons MODERATION-LEGAL.md § 4 step 2 says not to press yet.
  isChildSafetyReason,
  CHILD_SAFETY_DOC,
  // Test seams: the hourly window is process-global, and the pure helpers are
  // the parts worth pinning.
  __testing: {
    isMailable,
    dedupe,
    configuredRecipients,
    allowAlertEmail,
    allowChildSafetyEmail,
    isChildSafetyReason,
    safeSubject,
    labelField,
    alertHtml,
    MODERATION_INBOX,
    EMAILS_PER_HOUR,
    MAX_RECIPIENTS,
    CHILD_SAFETY_REASONS,
    CHILD_SAFETY_DOC,
    resetEmailWindow: () => {
      emailWindow.startedAt = 0;
      emailWindow.count = 0;
      childSafetyEmailWindow.startedAt = 0;
      childSafetyEmailWindow.count = 0;
    },
  },
};
