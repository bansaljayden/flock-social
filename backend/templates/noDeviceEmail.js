'use strict';
// The email that stands in for a notification (services/noDeviceEmail.js).
const { escapeHtml, baseWebUrl } = require('../services/emailService');

const SENDER_POSTAL = 'Flock Social LLC, 2610 Long Ridge Dr, Hellertown, PA 18055';
const MAX_PERSON = 40;
const MAX_PLAN = 60;

// A letter or digit, a dot, then two or more letters with no space between them
// ("flock.app", "bit.ly/x"), or a scheme.
const LOOKS_LIKE_A_LINK = /[\p{L}\p{N}\p{M}][.\u3002][\p{L}\p{M}]{2,}|\p{Nd}{1,3}(?:[.\u3002]\p{Nd}{1,3}){3}|:\/\//u;

function shown(value, max) {
  if (typeof value !== 'string') return '';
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
  if (kind === 'flock_rsvp' || kind === 'guest_rsvp') {
    return {
      subject: 'Someone answered your plan',
      greeting,
      line: `You have a new answer on ${shown(planName, MAX_PLAN) || 'your plan'}.`,
      button: "Open it to see who's in",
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
