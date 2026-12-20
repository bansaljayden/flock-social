/**
 * Now the title is the read's own sentence (why, when it is known) and the body is the
 * one fact a person fears, said once.
 */
const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const HOME = APP.slice(APP.indexOf('const HomeScreen = () => {'), APP.indexOf('// The past flocks screen was declared here'));

test('a list that did not load says the plans are still there, once, with Try again', () => {
  const note = HOME.slice(HOME.indexOf('{!flocksLoading && flocksError && ('), HOME.indexOf('{/* Nothing on yet.'));
  expect(note).toContain('title={flocksError}');
  expect(note).toContain('body="Your plans are still there."');
  expect(note).toContain('>Try again</button>');
  expect(note).not.toMatch(/not the list|failing to load|Nothing has been cancelled/);
  // The title's own default is a plain sentence too.
  expect(APP).toContain("setFlocksError(userMessage(err, 'Your flocks are not loading right now.'));");
});

test('a newcomer is told what a flock is before being asked to start one', () => {
  expect(HOME).toContain("'A flock is a plan with your friends. Start one and drop the invite link in the group chat. Nobody needs the app to see the plan and vote.'");
  // The title keeps the brand word; the body defines it.
  expect(HOME).toContain("'No flocks yet'");
});
