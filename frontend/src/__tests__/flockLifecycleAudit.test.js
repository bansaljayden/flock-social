const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

test('a dead invite card leaves on 404 or 409 from accept or decline, and on deletion', () => {
  const app = read('App.js');
  expect((app.match(/if \(err\?\.status === 404 \|\| err\?\.status === 409\) \{\n\s+setPendingFlockInvites\(prev => prev\.filter\(f => f\.id !== flockId\)\);/g) || []).length).toBe(2);
  expect(app).toContain("setFlocks(prev => prev.filter(f => f.id !== data.flockId));\n      setPendingFlockInvites(prev => prev.filter(f => f.id !== data.flockId));");
});

test('an invite card follows a time or venue change and leaves when the plan finishes', () => {
  const app = read('App.js');
  expect(app).toContain("}).filter(f => f.status !== 'completed' && f.status !== 'cancelled'));");
  expect(app).toContain("time: data.event_time ? formatEventTime(data.event_time) : f.time,\n          eventTime: data.event_time || f.eventTime || null,\n          status: data.status === 'planning' ? 'voting' : (data.status || f.status),\n        };\n      }).filter(");
});

test('faces on the card follow joins and leaves', () => {
  const app = read('App.js');
  expect(app).toContain("? [...f.memberPreviews, { id: data.userId, name: data.userName, profile_image_url: data.userImage || null }]");
  expect(app).toContain("memberPreviews: Array.isArray(f.memberPreviews) ? f.memberPreviews.filter(m => m.id !== data.userId) : f.memberPreviews,");
});

test('reordering while searching keeps the hidden plans in the order', () => {
  const app = read('screens/ChatListScreen.js');
  expect(app).toContain("const swapInFullOrder = (flockId, otherId) => {\n      const full = sortedFlocks.map(f => f.id);");
  expect(app).toContain("swapInFullOrder(flockId, visible[idx - 1]);");
  expect(app).toContain("swapInFullOrder(flockId, visible[idx + 1]);");
  expect(app).not.toContain("const ids = filteredFlocks.map(f => f.id);");
});

test('a new plan counts only the host as going, and a cancelled plan reads as finished', () => {
  const create = read('screens/CreateScreen.js');
  const detail = read('screens/FlockDetail.js');
  expect(create).toContain("members: [], invited: invitedNames, memberCount: 1, invitesOut: acceptedInvites > 0,");
  expect(detail).toContain("const isCompleted = flock.status === 'completed' || flock.status === 'cancelled';");
  expect(detail).toContain("{isCompleted ? (wasCalledOff(flock.status, flock.eventTime) ? 'Cancelled' : flock.status === 'cancelled' ? 'Over' : 'Done') : isConfirmed ? 'Locked in' : 'Planning'}");
});
