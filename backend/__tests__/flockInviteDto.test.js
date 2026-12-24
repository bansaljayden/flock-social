// The invite card DTO and the live invite carry what the card needs. From
// the Nest trace of 2026-09-04. Source contracts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const flocks = fs.readFileSync(path.join(__dirname, '..', 'routes', 'flocks.js'), 'utf8');

test('the live invite from a new flock says when and where', () => {
  const i = flocks.indexOf("io.to(`user:${uid}`).emit('flock_invite_received', {");
  const emit = flocks.slice(i, i + 900);
  assert.match(emit, /finished: false,[\s\S]{0,240}eventTime: flock\.event_time \|\| null,\s*venueName: flock\.venue_name \|\| null,\s*goingCount: 1,/,
    'every producer of this event says whether the plan has ended');
});
