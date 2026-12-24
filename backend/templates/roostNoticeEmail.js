// The prices are the ones in Terms 9.6 (roostNotice.test.js compares them).
const { baseWebUrl } = require('../services/emailService');
const { letterText, letterHtml } = require('./letter');

// Changing it means changing the Terms, with the 30 days' notice they promise.
const ROOST_MONTHLY_USD = 99;
const ROOST_YEARLY_USD = 990;
const ROOST_TRIAL_DAYS = 14;

// "October 25, 2026", on the clock of the markets Flock runs in.
function longDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', month: 'long', day: 'numeric', year: 'numeric',
  }).format(d);
}

function lines({ businessName, chargeNotBefore }) {
  const date = longDate(chargeNotBefore);
  const name = businessName && String(businessName).trim() ? String(businessName).trim() : 'there';
  const web = baseWebUrl().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return {
    date,
    greeting: `Hi ${name},`,
    paragraphs: [
      `From ${date}, Roost becomes a paid plan: $${ROOST_MONTHLY_USD} a month or $${ROOST_YEARLY_USD} a year per location, with a ${ROOST_TRIAL_DAYS}-day free trial. Roost is the forecast for your venue, the Roost cards and answers, the week view and the Monday email.`,
      `Until ${date}, your venue keeps everything it has today and nothing is charged.`,
      'What stays free: your venue account and listing, replying to reviews, the 0 to 100 busyness report, posting deals and events, and seeing which flocks have your venue in their vote.',
      `Nothing is charged unless you subscribe yourself on ${web}, and you can cancel there at any time. If you subscribe before ${date}, the first charge is no earlier than ${date}. The full terms are in section 9.6 at ${web}/terms.`,
      'Questions: reply to this email.',
    ],
    signoff: 'Flock Social LLC',
  };
}

function roostNoticeSubject({ chargeNotBefore }) {
  return `Roost, Flock's venue plan, starts on ${longDate(chargeNotBefore)}`;
}

const renderRoostNoticeText = (input) => letterText(lines(input));
const renderRoostNoticeHtml = (input) => letterHtml(lines(input));

module.exports = {
  roostNoticeSubject,
  renderRoostNoticeText,
  renderRoostNoticeHtml,
  longDate,
  ROOST_MONTHLY_USD,
  ROOST_YEARLY_USD,
  ROOST_TRIAL_DAYS,
};
