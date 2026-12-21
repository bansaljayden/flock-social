/** Arabic or Hebrew written in a chat or a plan's name runs right to left, decided by its own first letter. */

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');

test('a message body takes its direction from its text, and keeps clear of the right edge like the time under it', () => {
  const ROW = read('components', 'chat', 'MessageRow.js');
  const at = ROW.indexOf('className="chat-row-body"');
  expect(at).toBeGreaterThan(-1);
  const tag = ROW.slice(at, ROW.indexOf('>\n', at));
  expect(tag).toMatch(/dir="auto"/);
  expect(tag).toMatch(/paddingRight: '16px'/);
  expect(tag).not.toMatch(/paddingInlineEnd/);
});

test('the chat box and the plan name box follow what is typed into them', () => {
  const BAR = read('components', 'chat', 'ChatInputBar.js');
  const box = BAR.slice(BAR.indexOf('<textarea'), BAR.indexOf('/>', BAR.indexOf('<textarea')));
  expect(box).toMatch(/dir="auto"/);
  const CREATE = read('screens', 'CreateScreen.js');
  expect(CREATE).toMatch(/id="flock-name-input" maxLength=\{255\} dir="auto"/);
});
