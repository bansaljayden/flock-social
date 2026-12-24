import { venueWords } from './venueWords';

// The venue's QR code as a card to print and stand by the register: what scanning does, the
// venue's name and the code, large enough to print.
const CARD_W = 1200;
const CARD_H = 1500;
const CARD_INK = '#16283d';
const SIDE = 100;
const QR_SIDE = 820;

export function qrCardHeadline(venueName, category) {
  const place = String(venueName || '').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
  const plan = venueWords(category).qrPlan;
  return place ? `Scan to plan your next ${plan} at ${place}` : `Scan to plan your next ${plan} here`;
}

// Greedy word wrap; a word wider than the line keeps a line of its own.
export function wrapLines(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(' ').filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// Lines of even length, so no word is left alone at the end: the narrowest width that wraps
// into no more lines.
export function balancedLines(ctx, text, maxWidth) {
  const lines = wrapLines(ctx, text, maxWidth);
  if (lines.length < 2) return lines;
  let lo = maxWidth / 2;
  let hi = maxWidth;
  for (let k = 0; k < 12; k++) {
    const mid = (lo + hi) / 2;
    if (wrapLines(ctx, text, mid).length > lines.length) lo = mid;
    else hi = mid;
  }
  return wrapLines(ctx, text, hi);
}

function svgImage(svgEl) {
  const xml = new XMLSerializer().serializeToString(svgEl);
  return new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('qr image'));
    i.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
  });
}

// The app's own fonts, or the fallbacks after a short wait: a font that never loads must not
// hold the save.
function fontsReady() {
  const fonts = typeof document !== 'undefined' && document.fonts;
  if (!fonts || typeof fonts.load !== 'function') return Promise.resolve();
  const loads = Promise.all([fonts.load('600 84px Fraunces'), fonts.load('800 52px "Hanken Grotesk"')]).catch(() => {});
  return Promise.race([loads, new Promise((resolve) => setTimeout(resolve, 1500))]);
}

export async function qrCardFile(svgEl, { venueName = '', category = '', name = 'flock-qr.png' } = {}) {
  const [img] = await Promise.all([svgImage(svgEl), fontsReady()]);
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('qr image');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // Wordmark at the foot, the code above it, the words in the room left at the top.
  const markY = CARD_H - 90 - 26;
  const qrTop = CARD_H - 90 - 52 - 70 - QR_SIDE;
  const textTop = 90;
  const textRoom = qrTop - 50 - textTop;
  const headline = qrCardHeadline(venueName, category);
  let size = 84;
  let lines = [];
  for (; size >= 40; size -= 4) {
    ctx.font = `600 ${size}px Fraunces, Georgia, serif`;
    lines = balancedLines(ctx, headline, CARD_W - 2 * SIDE);
    if (lines.length * size * 1.15 <= textRoom) break;
  }
  const lineH = size * 1.15;
  ctx.fillStyle = CARD_INK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const firstY = textTop + (textRoom - lines.length * lineH) / 2 + lineH / 2;
  lines.forEach((l, k) => ctx.fillText(l, CARD_W / 2, firstY + k * lineH, CARD_W - 2 * SIDE));

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, (CARD_W - QR_SIDE) / 2, qrTop, QR_SIDE, QR_SIDE);

  ctx.font = '800 52px "Hanken Grotesk", -apple-system, "Segoe UI", sans-serif';
  ctx.fillText('Flock', CARD_W / 2, markY);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('qr image');
  return new File([blob], name, { type: 'image/png' });
}

// A phone gets its share sheet, which has Save Image; a computer gets the file ('saved').
export async function saveQrFile(file) {
  const touch = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file] });
    return 'shared';
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'saved';
}
