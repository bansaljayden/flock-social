/**
 * The venue's saved QR code is a card to print: it says what scanning does and names the venue,
 * in even lines.
 */
import fs from 'fs';
import path from 'path';
import { qrCardHeadline, wrapLines, balancedLines } from '../lib/qrImage';

const BAR = 'Bar / Nightclub';

// Ten points a character, so widths are easy to reason about.
const ctx = { measureText: (s) => ({ width: String(s).length * 10 }) };

describe('the words on the venue QR card', () => {
  test('names the venue, or says here without a name', () => {
    expect(qrCardHeadline('Copper Kettle Tap Room', BAR)).toBe('Scan to plan your next night out at Copper Kettle Tap Room');
    expect(qrCardHeadline('', BAR)).toBe('Scan to plan your next night out here');
    expect(qrCardHeadline(null, BAR)).toBe('Scan to plan your next night out here');
    expect(qrCardHeadline('  The \n Bayou  ', BAR)).toBe('Scan to plan your next night out at The Bayou');
    expect(qrCardHeadline('x'.repeat(200), BAR)).toBe(`Scan to plan your next night out at ${'x'.repeat(80)}`);
  });

  test('a cafe, or a venue with no type, is a meetup and never a night out', () => {
    expect(qrCardHeadline('Corner Cup', 'Cafe / Coffee')).toBe('Scan to plan your next meetup at Corner Cup');
    expect(qrCardHeadline('Clay Room', 'Other')).toBe('Scan to plan your next meetup at Clay Room');
    expect(qrCardHeadline('Corner Cup')).toBe('Scan to plan your next meetup at Corner Cup');
    expect(qrCardHeadline('', 'Cafe / Coffee')).toBe('Scan to plan your next meetup here');
  });

  test("the saved card is drawn with the venue's own type", () => {
    const dash = fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8');
    expect(dash).toContain("qrCardFile(svg, { venueName: venueProfile?.business_name, category: venueProfile?.category, name: 'flock-qr.png' })");
    const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'qrImage.js'), 'utf8');
    expect(lib).toContain('const headline = qrCardHeadline(venueName, category);');
  });

  test('wrapping keeps every word, in order, inside the width', () => {
    const text = qrCardHeadline('Copper Kettle Tap Room', BAR);
    const lines = wrapLines(ctx, text, 250);
    expect(lines.join(' ')).toBe(text);
    for (const l of lines) expect(l.length * 10).toBeLessThanOrEqual(250);
  });

  test('a word wider than the line gets a line of its own', () => {
    expect(wrapLines(ctx, 'at Supercalifragilistic Bar', 100)).toEqual(['at', 'Supercalifragilistic', 'Bar']);
  });

  test('balanced lines use as many lines as plain wrapping, and none is left nearly empty', () => {
    const text = qrCardHeadline('Copper Kettle Tap Room', BAR);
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
