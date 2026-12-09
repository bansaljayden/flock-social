// The test setup refuses a request no test mocked, so a page that asks the
// API on mount cannot call the live service from a test run.
import fs from 'fs';
import path from 'path';

test('an unmocked request is refused and names its address', async () => {
  await expect(fetch('https://api.flockcorp.com/api/health')).rejects.toThrow(
    'Network request blocked in tests: https://api.flockcorp.com/api/health'
  );
  await expect(fetch({ url: 'https://example.com/x' })).rejects.toThrow('https://example.com/x');
});

test('the refusal lives in the shared setup file, so every suite gets it', () => {
  const setup = fs.readFileSync(path.join(__dirname, '..', 'setupTests.js'), 'utf8');
  expect(setup).toMatch(/global\.fetch = \(input\) =>/);
  expect(setup).toMatch(/Promise\.reject\(new TypeError\(`Network request blocked in tests/);
});
