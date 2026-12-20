const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

test('the roster loader keeps the hidden count on the flock and the live guest count subtracts it', () => {
  expect(app).toMatch(/\{ \.\.\.f, members, guests, hiddenAccepted, memberCount: Math\.max\(0, \(data\.momentum\?\.accepted \?\? acceptedCount\) - hiddenAccepted\)/);
  expect(app).toMatch(/return \{ \.\.\.f, guests, memberCount: Math\.max\(0, Number\(data\.going\) - \(f\.hiddenAccepted \|\| 0\)\) \};/);
  expect(app).not.toMatch(/memberCount: data\.going \}/);
});

test('the plan screen and the chat measure the hidden count against the server\'s member_count', () => {
  expect(app).toMatch(/const hiddenAccepted = Math\.max\(0, \(data\.flock\?\.member_count \?\? acceptedCount\) - members\.filter\(m => m\.status === 'accepted'\)\.length\);/);
  expect(app).toMatch(/const hidden = Math\.max\(0, \(data\.flock\?\.member_count \?\? accepted\.length\) - members\.length\);/);
  expect(app).toMatch(/hiddenAccepted: hidden,/);
});

test('given the same response, the two loaders put the same number on the card', () => {
  const data = {
    flock: { member_count: 4 },
    momentum: { accepted: 5 },
    members: [
      { id: 1, status: 'accepted' }, { id: 2, status: 'accepted' }, { id: 3, status: 'accepted' },
    ],
  };
  // Lifted from the source, so the arithmetic under test is the arithmetic
  // that ships.
  const detailHidden = app.match(/const hiddenAccepted = (Math\.max\(0, \(data\.flock\?\.member_count \?\? acceptedCount\) - members\.filter\(m => m\.status === 'accepted'\)\.length\));/)[1];
  const detailCount = app.match(/hiddenAccepted, memberCount: (Math\.max\(0, \(data\.momentum\?\.accepted \?\? acceptedCount\) - hiddenAccepted\))/)[1];
  const chatHidden = app.match(/const hidden = (Math\.max\(0, \(data\.flock\?\.member_count \?\? accepted\.length\) - members\.length\));/)[1];
  const chatCount = app.match(/memberCount: (Math\.max\(0, \(data\.momentum\?\.accepted \?\? accepted\.length\) - hidden\)),/)[1];

  const members = data.members;
  const acceptedCount = members.filter((m) => m.status === 'accepted').length;
  // eslint-disable-next-line no-new-func
  const hiddenAccepted = new Function('data', 'members', 'acceptedCount', `return ${detailHidden};`)(data, members, acceptedCount);
  // eslint-disable-next-line no-new-func
  const planHeading = new Function('data', 'acceptedCount', 'hiddenAccepted', `return ${detailCount};`)(data, acceptedCount, hiddenAccepted);
  // eslint-disable-next-line no-new-func
  const hidden = new Function('data', 'members', 'accepted', `return ${chatHidden};`)(data, members, members);
  // eslint-disable-next-line no-new-func
  const listCard = new Function('data', 'accepted', 'hidden', `return ${chatCount};`)(data, members, hidden);

  expect(hiddenAccepted).toBe(1);
  expect(hidden).toBe(1);
  expect(planHeading).toBe(4);
  expect(listCard).toBe(4);
});
