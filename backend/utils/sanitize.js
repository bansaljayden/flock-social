// stripHtml — remove markup from user text, and change nothing else.

// Elements whose content is raw text rather than markup.
const RAW_TEXT_END = new Map([
  ['script', /<\/script[\s/>]/gi],
  ['style', /<\/style[\s/>]/gi],
]);

// C0 control characters and DEL, except tab, newline and CR.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const isAlpha = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

// Index just past the next '>', or the end of the string.
function skipToGt(s, from) {
  const gt = s.indexOf('>', from);
  return gt === -1 ? s.length : gt + 1;
}

// Consume a tag whose name starts at `i` (i.e. just past `<` or `</`), and return the
// index just past its `>`, or the end of the string if it never closes.
function skipTag(s, i) {
  const n = s.length;
  while (i < n && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>') i++;
  let afterEquals = false;
  while (i < n) {
    const c = s[i];
    if (c === '>') return i + 1;
    if (isSpace(c)) { i++; continue; }
    if (c === '=') { afterEquals = true; i++; continue; }
    if (afterEquals && (c === '"' || c === "'")) {
      const close = s.indexOf(c, i + 1);
      if (close === -1) return n;
      i = close + 1;
      afterEquals = false;
      continue;
    }
    afterEquals = false;
    i++;
  }
  return n;
}

// Lowercased tag name starting at `i`.
function readTagName(s, i) {
  let j = i;
  while (j < s.length && !isSpace(s[j]) && s[j] !== '/' && s[j] !== '>') j++;
  return s.slice(i, j).toLowerCase();
}

// Index just past the matching end tag of a raw-text element, or the end of the string
// (an unclosed <script> swallows the rest, exactly as it does in a browser).
function skipRawTextBody(s, from, tag) {
  const re = RAW_TEXT_END.get(tag);
  re.lastIndex = from;
  const m = re.exec(s);
  if (!m) return s.length;
  return skipTag(s, m.index + 2);
}

// `<!--` opens a comment; it ends at `-->` or `--!>`, and `<!-->` / `<!--->` are already
// complete.
function skipDeclaration(s, lt) {
  if (s.startsWith('<!--', lt)) {
    if (s.startsWith('>', lt + 4)) return lt + 5;
    if (s.startsWith('->', lt + 4)) return lt + 6;
    const end = s.indexOf('-->', lt + 4);
    const bang = s.indexOf('--!>', lt + 4);
    if (end === -1 && bang === -1) return s.length;
    if (end === -1) return bang + 4;
    if (bang === -1) return end + 3;
    return end < bang ? end + 3 : bang + 4;
  }
  return skipToGt(s, lt + 2);
}

// One tokenizing pass: copy text through, drop markup.
function stripOnce(s) {
  let out = '';
  let i = 0;
  const n = s.length;
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt === -1) { out += s.slice(i); break; }
    out += s.slice(i, lt);

    const next = s[lt + 1];
    if (next === '!') {
      i = skipDeclaration(s, lt);
    } else if (next === '?') {
      i = skipToGt(s, lt + 2);
    } else if (next === '/') {
      // `</x…>` is an end tag; `</>` and `</ x>` are bogus comments, which a
      // parser also discards.
      i = isAlpha(s[lt + 2]) ? skipTag(s, lt + 2) : skipToGt(s, lt + 2);
    } else if (isAlpha(next)) {
      const name = readTagName(s, lt + 1);
      const after = skipTag(s, lt + 1);
      i = RAW_TEXT_END.has(name) ? skipRawTextBody(s, after, name) : after;
    } else {
      // Not a tag open. This is the "5 > 3" / "pizza < tacos" case: a literal
      // less-than in ordinary text, kept as the user typed it.
      out += '<';
      i = lt + 1;
    }
  }
  return out;
}

const MAX_PASSES = 8;

function stripHtml(str) {
  if (typeof str !== 'string') return str;
  let cur = str.replace(CONTROL_CHARS, '');
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = stripOnce(cur);
    if (next === cur) return cur;
    cur = next;
  }
  return cur.replace(/[<>]/g, '');
}

/** Sanitize each element of an array of strings (profile interests are the only caller). */
function sanitizeArray(arr) {
  if (!Array.isArray(arr)) return arr;
  const out = [];
  for (const item of arr) {
    if (typeof item === 'string') out.push(stripHtml(item));
    else if (typeof item === 'number' || typeof item === 'boolean') out.push(item);
  }
  return out;
}

module.exports = { stripHtml, sanitizeArray };
