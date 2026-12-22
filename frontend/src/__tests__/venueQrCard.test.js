/**
 * The venue's saved QR code is a card to print: it says what scanning does and names the venue,
 * in even lines.
 */
import { qrCardHeadline, wrapLines, balancedLines } from '../lib/qrImage';

// Ten points a character, so widths are easy to reason about.
const ctx = { measureText: (s) => ({ width: String(s).length * 10 }) };

describe('the words on the venue QR card', () => {
  test('names the venue, or says here without a name', () => {
    expect(qrCardHeadline('Copper Kettle Tap Room')).toBe('Scan to plan your next night out at Copper Kettle Tap Room');
    expect(qrCardHeadline('')).toBe('Scan to plan your next night out here');
    expect(qrCardHeadline(null)).toBe('Scan to plan your next night out here');
    expect(qrCardHeadline('  The \n Bayou  ')).toBe('Scan to plan your next night out at The Bayou');
    expect(qrCardHeadline('x'.repeat(200))).toBe(`Scan to plan your next night out at ${'x'.repeat(80)}`);
  });

  test('wrapping keeps every word, in order, inside the width', () => {
    const text = qrCardHeadline('Copper Kettle Tap Room');
    const lines = wrapLines(ctx, text, 250);
    expect(lines.join(' ')).toBe(text);
    for (const l of lines) expect(l.length * 10).toBeLessThanOrEqual(250);
  });

  test('a word wider than the line gets a line of its own', () => {
    expect(wrapLines(ctx, 'at Supercalifragilistic Bar', 100)).toEqual(['at', 'Supercalifragilistic', 'Bar']);
  });

  test('balanced lines use as many lines as plain wrapping, and none is left nearly empty', () => {
    const text = qrCardHeadline('Copper Kettle Tap Room');
    const plain = wrapLines(ctx, text, 260);
    const even = balancedLines(ctx, text, 260);
    expect(even).toHaveLength(plain.length);
    expect(even.join(' ')).toBe(text);
    const spread = (ls) => Math.max(...ls.map((l) => l.length)) - Math.min(...ls.map((l) => l.length));
    expect(spread(even)).toBeLessThan(spread(plain));
    expect(Math.min(...even.map((l) => l.length))).toBeGreaterThan(10);
  });

  test('one line stays one line', () => {
    expect(balancedLines(ctx, 'Scan here', 500)).toEqual(['Scan here']);
  });
});
