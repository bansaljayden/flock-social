import fs from 'fs';
import path from 'path';

const CHAT = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8');

test('the vote row name clamps at two lines instead of one', () => {
  const at = CHAT.indexOf('}}>{v.venue}</h4>');
  expect(at).toBeGreaterThan(-1);
  const style = CHAT.slice(CHAT.lastIndexOf('<h4 style={{', at), at);
  expect(style).toContain("display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical'");
  expect(style).not.toContain("whiteSpace: 'nowrap'");
});

test('the host still gets the Lock it in button on the same row', () => {
  expect(CHAT).toContain("aria-label={`Lock in ${v.venue}`}");
});
