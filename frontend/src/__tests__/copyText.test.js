/** Copying a link where the browser allows the clipboard, and where it does not. */
import { copyText } from '../lib/copyText';

const LINK = 'https://flockcorp.com/w/abc';
const clipboard = (writeText) => Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: writeText && { writeText } });
const boxes = () => document.querySelectorAll('textarea').length;

afterEach(() => {
  delete window.navigator.clipboard;
  delete document.execCommand;
  document.body.innerHTML = '';
});

test('goes to the clipboard, and touches nothing on the page', async () => {
  const writeText = jest.fn(() => Promise.resolve());
  clipboard(writeText);
  document.execCommand = jest.fn();
  await copyText(LINK);
  expect(writeText).toHaveBeenCalledWith(LINK);
  expect(document.execCommand).not.toHaveBeenCalled();
});

test.each([
  ['refuses', () => Promise.reject(new Error('denied'))],
  ['has no', undefined],
])('a browser that %s clipboard copies the selected words, and the focus goes back', async (_, writeText) => {
  clipboard(writeText);
  document.body.innerHTML = '<button>Copy link</button>';
  document.querySelector('button').focus();
  let taken = '';
  document.execCommand = jest.fn((what) => {
    const box = document.activeElement;
    taken = `${what}: ${box.value.slice(box.selectionStart, box.selectionEnd)}`;
    return true;
  });
  await copyText(LINK);
  expect(taken).toBe(`copy: ${LINK}`);
  expect(boxes()).toBe(0);
  expect(document.activeElement.textContent).toBe('Copy link');
});

test.each([
  ['says no', () => false],
  ['throws', () => { throw new Error('no'); }],
  ['is not there', undefined],
])('throws when that %s too, and leaves nothing behind', async (_, execCommand) => {
  clipboard(() => Promise.reject(new Error('denied')));
  if (execCommand) document.execCommand = execCommand;
  await expect(copyText(LINK)).rejects.toThrow();
  expect(boxes()).toBe(0);
});
