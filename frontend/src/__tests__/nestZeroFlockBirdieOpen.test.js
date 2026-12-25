/**
 * HomeScreen is called inside FlockAppInner and cannot be rendered on its own, so the
 * page's order and the gates are read off App.js's source.
 */
const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function between(src, from, to) {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start + 1);
  if (start === -1 || end === -1) throw new Error(`the Nest moved: no \`${start === -1 ? from : to}\``);
  return src.slice(start, end);
}

const HOME = strip(between(APP, 'const HomeScreen = () => {', 'const renderConsumerVenueCard = '));
const EMPTY = between(HOME, '{!flocksLoading && !flocksError && liveFlocks.length === 0 && (', '{heroFlock && (');

test('with a thread open, Start a flock and Add friends still render: nothing about the thread gates them', () => {
  expect(EMPTY).toMatch(/<button data-nest-keep="" className="hit44" onClick=\{\(\) => setCurrentScreen\('create'\)\}/);
  expect(EMPTY).toMatch(/onClick=\{openAddFriendsFromNest\}/);
  // The only thing the open thread changes in the empty state is the art.
  expect(EMPTY.match(/nestThreadOpen/g)).toHaveLength(2);
});

test('with plans, Birdie comes after them: the person\'s own plans first, never an answer between them', () => {
  const coming = HOME.indexOf('<NestComingUp groups={nestComing}');
  const still = HOME.indexOf('<NestStillOpen cards={nestStillOpen} />');
  const after = HOME.indexOf('{!nestBirdieFirst && nestBirdieSection}');
  const footer = HOME.indexOf('<footer data-nest-band="footer"');
  expect(coming).toBeGreaterThan(-1);
  expect(still).toBeGreaterThan(coming);
  expect(after).toBeGreaterThan(still);
  expect(footer).toBeGreaterThan(after);
  // One section, placed in one of the two spots.
  expect(HOME.match(/<NestBirdieSection/g)).toHaveLength(1);
  expect(HOME).toMatch(/sectionRef=\{setNestBirdieBand\}/);
});
