'use strict';
// ---------------------------------------------------------------------------
// THE EMAIL THAT STANDS IN FOR A NOTIFICATION (services/noDeviceEmail.js).
//
// Two messages, one shape: somebody asked to be this person's friend, or
// invited them to a plan, and the account has no phone for the notification
// to ring. The email says who and what, and its one button opens the place in
// Flock where it is answered.
//
// WHAT COMES FROM OTHER PEOPLE. The sender's name and the plan's name are
// text another account typed. Both are cleaned by `shown()` before they reach
// a subject line or a body: control characters and line breaks out, runs of
// space collapsed, a length a subject line can carry. A name that carries a
// web address is not printed at all, because an inbox turns "example.com"
// into a link and this message goes out under Flock's own name; the email
// then says "Someone" or "a plan", and the app still shows the real one. The
// HTML part escapes everything, so a name can never become markup.
//
// THE LAST LINES are the reason the email was sent, the link that stops these
// emails, and the postal address. Nothing else is small print.
// ---------------------------------------------------------------------------
const { escapeHtml, baseWebUrl } = require('../services/emailService');

const SENDER_POSTAL = 'Flock Social LLC, 2610 Long Ridge Dr, Hellertown, PA 18055';
const MAX_PERSON = 40;
const MAX_PLAN = 60;

// A letter or digit, a dot, then two or more letters with no space between
// them ("flock.app", "bit.ly/x"), or a scheme. "Dr. Lee" and "J.R. Smith" pass.
// Letters in any script, because a web address does not have to be ASCII and
// an inbox turns one with an accent or in Cyrillic into a link just the same.
// The second dot is the ideographic full stop, which a browser reads as one;
// the full-width forms are folded to these by the NFKC step in shown().
// Marks count as letters on both sides: a label can end in a combining mark,
// and an ending in Devanagari or Thai has vowel marks inside it.
// Four numbers with dots between them are an address too ("10.0.0.1"), and
// some mail apps make a link of one. "Room 2.5" and "v1.2.3" pass.
const LOOKS_LIKE_A_LINK = /[\p{L}\p{N}\p{M}][.\u3002][\p{L}\p{M}]{2,}|\p{Nd}{1,3}(?:[.\u3002]\p{Nd}{1,3}){3}|:\/\//u;

function shown(value, max) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const flat = value.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat || LOOKS_LIKE_A_LINK.test(flat)) return '';
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}\u2026`;
}

function firstName(value) {
  const whole = shown(value, MAX_PERSON);
  return whole ? whole.split(' ')[0] : '';
}

function parts({ kind, toName, fromName, planName }) {
  const from = shown(fromName, MAX_PERSON) || 'Someone';
  const to = firstName(toName);
  const greeting = to ? `Hi ${to},` : 'Hi,';
  if (kind === 'flock_invite') {
    const plan = shown(planName, MAX_PLAN);
    return {
      subject: plan ? `${from} invited you to ${plan}` : `${from} invited you to a plan on Flock`,
      greeting,
      line: plan ? `${from} invited you to ${plan} on Flock.` : `${from} invited you to a plan on Flock.`,
      button: 'See the plan',
    };
  }
  return {
    subject: `${from} wants to be friends on Flock`,
    greeting,
    line: `${from} sent you a friend request on Flock.`,
    button: 'Answer the request',
  };
}

const WHY = 'Flock emailed you because your account has no phone with notifications on.';

function noDeviceEmailSubject(input) {
  return parts(input).subject;
}

function renderNoDeviceEmailText(input) {
  const p = parts(input);
  const stop = input.stopUrl
    ? `Stop these emails: ${input.stopUrl}`
    : 'To stop these emails, reply to this message.';
  return [
    p.greeting,
    '',
    p.line,
    '',
    `${p.button}: ${input.link}`,
    '',
    WHY,
    stop,
    SENDER_POSTAL,
  ].join('\n');
}

function renderNoDeviceEmailHtml(input) {
  const p = parts(input);
  const link = escapeHtml(input.link);
  const stop = input.stopUrl
    ? `<a href="${escapeHtml(input.stopUrl)}" style="color: #a0aec0;">Stop these emails</a>.`
    : 'To stop these emails, reply to this message.';
  return `
      <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 24px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <img src="${escapeHtml(baseWebUrl())}/flock-logo.png" alt="Flock" width="64" height="64" style="border-radius: 16px;" />
        </div>
        <p style="font-size: 16px; color: #4a5568; line-height: 1.6; margin: 0 0 12px;">${escapeHtml(p.greeting)}</p>
        <h1 style="font-size: 22px; font-weight: 700; color: #0d2847; line-height: 1.35; margin: 0 0 24px;">${escapeHtml(p.line)}</h1>
        <p style="margin: 0 0 32px;">
          <a href="${link}" style="display: inline-block; background: #0d2847; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 10px; font-size: 16px; font-weight: 600;">${escapeHtml(p.button)}</a>
        </p>
        <p style="font-size: 13px; color: #a0aec0; line-height: 1.6; margin: 0;">
          ${escapeHtml(WHY)} ${stop}<br />${escapeHtml(SENDER_POSTAL)}
        </p>
      </div>
    `;
}

module.exports = {
  noDeviceEmailSubject,
  renderNoDeviceEmailText,
  renderNoDeviceEmailHtml,
  __test: { shown, firstName, LOOKS_LIKE_A_LINK, MAX_PERSON, MAX_PLAN, WHY, SENDER_POSTAL },
};
