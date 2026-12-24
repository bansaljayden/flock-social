'use strict';
// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests';
const t = require('../templates/noDeviceEmail');
const { shown, firstName, MAX_PERSON, MAX_PLAN, WHY, SENDER_POSTAL } = t.__test;

const STOP = 'https://api.flockcorp.com/api/unsubscribe/activity?token=abc';
const request = { kind: 'friend_request', toName: 'Sam Lee', fromName: 'Maya Patel', link: 'https://www.flockcorp.com/app?tab=requests', stopUrl: STOP };
const invite = { kind: 'flock_invite', toName: 'Sam Lee', fromName: 'Maya Patel', planName: 'Friday tacos', link: 'https://www.flockcorp.com/app?invite=12', stopUrl: STOP };

const answer = { kind: 'guest_rsvp', toName: 'Sam Lee', planName: 'Friday tacos', link: 'https://www.flockcorp.com/app?flock=12', stopUrl: STOP };

test('the plan answer email, whole', () => {
  assert.strictEqual(t.noDeviceEmailSubject(answer), 'Someone answered your plan');
  assert.strictEqual(t.renderNoDeviceEmailText(answer), [
    'Hi Sam,',
    '',
    'You have a new answer on Friday tacos.',
    '',
    "Open it to see who's in: https://www.flockcorp.com/app?flock=12",
    '',
    'Flock emailed you because your account has no phone with notifications on.',
    `Stop these emails: ${STOP}`,
    'Flock Social LLC, 2610 Long Ridge Dr, Hellertown, PA 18055',
  ].join('\n'));
  assert.ok(t.renderNoDeviceEmailText({ ...answer, kind: 'flock_rsvp', planName: 'bit.ly/x' }).includes('a new answer on your plan.'));
});

test('the friend request email, whole', () => {
  assert.strictEqual(t.noDeviceEmailSubject(request), 'Maya Patel wants to be friends on Flock');
  assert.strictEqual(t.renderNoDeviceEmailText(request), [
    'Hi Sam,',
    '',
    'Maya Patel sent you a friend request on Flock.',
    '',
    'Answer the request: https://www.flockcorp.com/app?tab=requests',
    '',
    'Flock emailed you because your account has no phone with notifications on.',
    `Stop these emails: ${STOP}`,
    'Flock Social LLC, 2610 Long Ridge Dr, Hellertown, PA 18055',
  ].join('\n'));
});

test('the plan invite email, whole', () => {
  assert.strictEqual(t.noDeviceEmailSubject(invite), 'Maya Patel invited you to Friday tacos');
  assert.strictEqual(t.renderNoDeviceEmailText(invite), [
    'Hi Sam,',
    '',
    'Maya Patel invited you to Friday tacos on Flock.',
    '',
    'See the plan: https://www.flockcorp.com/app?invite=12',
    '',
    'Flock emailed you because your account has no phone with notifications on.',
    `Stop these emails: ${STOP}`,
    'Flock Social LLC, 2610 Long Ridge Dr, Hellertown, PA 18055',
  ].join('\n'));
});

test('the HTML says the same thing, with one button and the same last lines', () => {
  for (const input of [request, invite, answer]) {
    const html = t.renderNoDeviceEmailHtml(input);
    const text = t.renderNoDeviceEmailText(input);
    assert.strictEqual((html.match(/<a /g) || []).length, 2, 'the button and the stop link, nothing else to click');
    assert.ok(html.includes(`href="${input.link.replace(/&/g, '&amp;')}"`));
    assert.ok(html.includes(`href="${STOP}"`));
    assert.ok(html.includes(WHY) && text.includes(WHY));
    assert.ok(html.includes(SENDER_POSTAL) && text.includes(SENDER_POSTAL));
    assert.ok(!/<script|javascript:|onerror=/i.test(html));
  }
});

test('with no stop link the email says how to stop instead of printing a dead one', () => {
  const text = t.renderNoDeviceEmailText({ ...request, stopUrl: null });
  const html = t.renderNoDeviceEmailHtml({ ...request, stopUrl: null });
  assert.ok(text.includes('To stop these emails, reply to this message.'));
  assert.ok(html.includes('To stop these emails, reply to this message.'));
  assert.ok(!text.includes('null') && !html.includes('null'));
});

test('a name cannot become markup', () => {
  const html = t.renderNoDeviceEmailHtml({ ...invite, fromName: '<b>Max</b> & "Co"', planName: "<img src=x onerror=alert(1)> O'Brien's" });
  assert.ok(html.includes('&lt;b&gt;Max&lt;/b&gt; &amp; &quot;Co&quot;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; O&#39;Brien&#39;s'));
  assert.ok(!html.includes('<b>') && !html.includes('<img src=x'));
});

test('a name that carries a web address is not printed', () => {
  for (const bad of ['Free $$ at evil.com', 'see bit.ly/x9', 'http://evil', 'visit www.evil.example now', 'a@b.co']) {
    assert.strictEqual(t.noDeviceEmailSubject({ ...request, fromName: bad }), 'Someone wants to be friends on Flock', bad);
    assert.strictEqual(t.noDeviceEmailSubject({ ...invite, planName: bad }), 'Maya Patel invited you to a plan on Flock', bad);
    assert.ok(!t.renderNoDeviceEmailText({ ...invite, fromName: bad, planName: bad }).includes(bad), bad);
  }
  // Ordinary names with a dot in them are left alone.
  for (const fine of ['Dr. Lee', 'J.R. Smith', 'Mary-Jane O. Hara', 'Tacos @ 7', 'Mile 3.5 run', "Emma's 21st!"]) {
    assert.strictEqual(shown(fine, 60), fine, fine);
  }
});

test('a web address in another script, or written with look-alike dots, is not printed either', () => {
  const c = (...points) => String.fromCodePoint(...points);
  const addresses = [
    `caf${c(0xe9)}.com`,                                                  // a label ending in an accented letter
    `${c(0x43f, 0x440, 0x438, 0x43c, 0x435, 0x440)}.${c(0x440, 0x444)}`,  // Cyrillic name and ending
    c(0xff45, 0xff56, 0xff49, 0xff4c, 0xff0e, 0xff43, 0xff4f, 0xff4d),    // full-width letters and dot
    `evil${c(0x3002)}com`,                                                // ideographic full stop
    `evil${c(0x2024)}com`,                                                // one dot leader
    `win at caf${c(0xe9)}.com tonight`,
    // Hindi: the name ends in a vowel mark and the ending has one inside it.
    `${c(0x939, 0x93f, 0x902, 0x926, 0x940)}.${c(0x915, 0x949, 0x92e)}`,
    `x${c(0x94d)}.${c(0x915, 0x949, 0x92e)}`,
  ];
  for (const bad of addresses) {
    assert.strictEqual(shown(bad, 60), '', JSON.stringify(bad));
    assert.strictEqual(t.noDeviceEmailSubject({ ...request, fromName: bad }), 'Someone wants to be friends on Flock');
    assert.strictEqual(t.noDeviceEmailSubject({ ...invite, planName: bad }), 'Maya Patel invited you to a plan on Flock');
  }
  // Names in those scripts with no address in them are printed as written.
  for (const fine of [`Jos${c(0xe9)} Mart${c(0xed)}nez`, `${c(0x7530, 0x4e2d)} ${c(0x592a, 0x90ce)}`, `${c(0x410, 0x43d, 0x43d, 0x430)} K.`, 'St. Patrick party']) {
    assert.strictEqual(shown(fine, 60), fine, JSON.stringify(fine));
  }
});

test('an address written as four numbers is not printed, and ordinary numbers are', () => {
  const c = (...points) => String.fromCodePoint(...points);
  const addresses = [
    '10.0.0.1',
    'meet at 192.168.1.20:8080/join',
    'x 203.0.113.7',
    `203${c(0x3002)}0${c(0x3002)}113${c(0x3002)}7`,                       // ideographic full stops
    c(0xff11, 0xff10, 0xff0e, 0xff10, 0xff0e, 0xff10, 0xff0e, 0xff11),    // full-width digits and dots
  ];
  for (const bad of addresses) {
    assert.strictEqual(shown(bad, 60), '', JSON.stringify(bad));
    assert.strictEqual(t.noDeviceEmailSubject({ ...request, fromName: bad }), 'Someone wants to be friends on Flock');
    assert.strictEqual(t.noDeviceEmailSubject({ ...invite, planName: bad }), 'Maya Patel invited you to a plan on Flock');
    const text = t.renderNoDeviceEmailText({ ...invite, planName: bad });
    assert.ok(!text.includes(bad.split(' ').pop()), JSON.stringify(bad));
  }
  for (const fine of ['Room 2.5', 'v1.2.3 launch party', '5.30 at the park', 'Pi day 3.14', '12.25 dinner', '1.5 mile walk 2.0']) {
    assert.strictEqual(shown(fine, 60), fine, fine);
  }
});

test('line breaks, control characters and invisible characters cannot shape a subject line', () => {
  const nasty = 'Maya' + String.fromCharCode(13, 10) + 'Bcc: x' + String.fromCharCode(0x200b, 0x202e, 0x2028, 9, 0) + '  Patel';
  const subject = t.noDeviceEmailSubject({ ...request, fromName: nasty });
  assert.strictEqual(subject, 'Maya Bcc: x Patel wants to be friends on Flock');
  for (const ch of subject) assert.ok(ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) < 127, JSON.stringify(ch));
});

test('a long name is cut to what a subject line can carry', () => {
  const person = shown('A'.repeat(300), MAX_PERSON);
  const plan = shown('B'.repeat(300), MAX_PLAN);
  assert.strictEqual(person.length, MAX_PERSON);
  assert.strictEqual(plan.length, MAX_PLAN);
  assert.ok(person.endsWith('\u2026') && plan.endsWith('\u2026'));
  assert.ok(t.noDeviceEmailSubject({ kind: 'flock_invite', fromName: 'A'.repeat(300), planName: 'B'.repeat(300) }).length <= 120);
});

test('missing names fall back to words that are still true', () => {
  assert.strictEqual(t.noDeviceEmailSubject({ kind: 'friend_request' }), 'Someone wants to be friends on Flock');
  assert.strictEqual(t.noDeviceEmailSubject({ kind: 'flock_invite', fromName: 'Maya' }), 'Maya invited you to a plan on Flock');
  assert.ok(t.renderNoDeviceEmailText({ kind: 'friend_request', link: 'https://www.flockcorp.com/app', stopUrl: STOP }).startsWith('Hi,\n'));
  assert.strictEqual(firstName('  Sam   Lee '), 'Sam');
  assert.strictEqual(firstName(42), '');
});

test('the words follow the house rules for anything a person reads', () => {
  for (const input of [request, invite]) {
    const text = t.renderNoDeviceEmailText(input);
    assert.ok(!/[\u2014\u2013]/.test(text), 'no dashes standing in for punctuation');
    assert.ok(!/!/.test(text), 'no exclamation marks');
    assert.ok(!/\b(just|simply|exciting|amazing)\b/i.test(text));
  }
});
