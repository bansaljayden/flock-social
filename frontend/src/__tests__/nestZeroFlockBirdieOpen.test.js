/**
 * HomeScreen is called inside FlockAppInner and cannot be rendered on its own, so the
 * page's order and the gates are read off App.js's source.
 */
const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HOME = strip(APP.slice(APP.indexOf('const HomeScreen = () => {'), APP.indexOf('// The past flocks screen was declared here')));
const EMPTY = HOME.slice(HOME.indexOf('{!flocksLoading && !flocksError && liveFlocks.length === 0 && ('), HOME.indexOf('{heroFlock && ('));

test('"open" means a thread in the page', () => {
  expect(HOME).toMatch(/const nestThreadOpen = aiChatMode === 'inline' && aiMessages\.length > 0;/);
});

test('with a thread open, Start a flock and Add friends still render: nothing about the thread gates them', () => {
  expect(EMPTY.length).toBeGreaterThan(500);
  expect(EMPTY).toMatch(/<button data-nest-keep="" className="hit44" onClick=\{\(\) => setCurrentScreen\('create'\)\}/);
  expect(EMPTY).toMatch(/onClick=\{openAddFriendsFromNest\}/);
  // The only thing the open thread changes in the empty state is the art.
  expect(EMPTY.match(/nestThreadOpen/g)).toHaveLength(2);
});

test('the painted crowd folds away, height and opacity, over 200 ms', () => {
  expect(EMPTY).toMatch(/<div data-nest-art="" style=\{\{ display: 'grid', width: '100%', gridTemplateRows: nestThreadOpen \? '0fr' : '1fr', opacity: nestThreadOpen \? 0 : 1, transition: 'grid-template-rows 200ms var\(--ease-out\), opacity 200ms var\(--ease-out\)' \}\}>/);
  const art = EMPTY.slice(EMPTY.indexOf('<div data-nest-art=""'));
  expect(art.indexOf('<EmptyMark name="crowd"')).toBeGreaterThan(-1);
  expect(art.indexOf('<EmptyMark name="crowd"')).toBeLessThan(art.indexOf("'No flocks yet'"));
});

test('Birdie is a section of the page after the empty state, not a panel over it', () => {
  const empty = HOME.indexOf('{!flocksLoading && !flocksError && liveFlocks.length === 0 && (');
  const first = HOME.indexOf('{nestBirdieFirst && nestBirdieSection}');
  expect(empty).toBeGreaterThan(-1);
  expect(first).toBeGreaterThan(empty);
  // With no plans to show, right after the empty state's two buttons.
  expect(HOME).toContain('const nestBirdieFirst = !flocksLoading && !flocksError && liveFlocks.length === 0;');
  expect(HOME.slice(empty, first)).not.toMatch(/<NestComingUp|<NestStillOpen/);
  // The thread renders INTO the section, through the panel's inline
  // presentation, which draws no backdrop and no sheet (birdieInline.test.js).
  expect(HOME).toMatch(/inline=\{nestBirdieInline\}/);
  expect(APP).toMatch(/const nestBirdieInline = aiChatMode === 'inline' && \(!birdieConsented \|\| aiMessages\.length > 0\) && \(/);
  // And the sheets over the page are for the panel and full screen only.
  expect(APP).toMatch(/const aiAssistantModal = \(isAiPanel \|\| isAiFullscreen\) && \(/);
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
