/** A scroll that should glide asks for it explicitly. */
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '');

test('App.js declares no scroll-behavior: smooth rule', () => {
  expect(code(read('App.js'))).not.toMatch(/scroll-behavior:\s*smooth/);
});

test('the scrolls that should glide still ask for it themselves', () => {
  expect(read('components/chat/MessageList.js')).toContain("el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });");
  expect(read('App.js')).toContain("el.scrollTo({ top: 0, behavior: 'smooth' });");
});

test('the scrolls that must arrive at once set no behavior, so nothing makes them glide', () => {
  expect(read('screens/ChatDetail.js')).toContain("el.scrollIntoView({ block: 'center' });");
  expect(read('components/chat/MessageList.js')).toContain('if (grew > 0) el.scrollTop = el.scrollTop + grew;');
});
