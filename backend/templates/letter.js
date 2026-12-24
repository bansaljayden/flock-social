const { escapeHtml } = require('../services/emailService');

function letterText(l) {
  return [l.greeting, '', ...l.paragraphs.flatMap((p) => [p, '']), l.signoff].join('\n');
}

function letterHtml(l) {
  const p = (text) => `<p style="font-size: 15px; color: #1a2b4a; line-height: 1.6; margin: 0 0 14px;">${escapeHtml(text)}</p>`;
  return [
    '<div style="max-width: 560px; margin: 0 auto; padding: 32px 24px; font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;">',
    p(l.greeting),
    ...l.paragraphs.map(p),
    p(l.signoff),
    '</div>',
  ].join('\n');
}

module.exports = { letterText, letterHtml };
