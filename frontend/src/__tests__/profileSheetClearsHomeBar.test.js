/** The person sheet a chat header opens ends on Close, which sat in the home indicator's strip. */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

test('the person sheet pads its bottom by the home indicator strip, as the report sheet does', () => {
  const at = APP.indexOf('ref={personSheetDrag.sheetRef}');
  expect(at).toBeGreaterThan(-1);
  const style = APP.slice(at, APP.indexOf('}}', at));
  expect(style).toMatch(/paddingBottom: 'var\(--safe-bottom\)'/);
});
