/** On a browser that is a download. */

import { isNativeShell } from '../lib/nativeShell';

export const EXPORT_FILENAME = 'flock-data-export.json';
export const EXPORT_MIME = 'application/json';

/** Pretty-printed, because a person opening this should be able to read it. */
export function exportText(payload) {
  return JSON.stringify(payload, null, 2);
}

/** The export must never carry image bytes. */
export function assertNoInlineImages(text) {
  return !/"data:image\//.test(text);
}

/** Hand the export to the person. */
export async function deliverExport(payload, deps = {}) {
  const {
    nav = typeof navigator === 'undefined' ? undefined : navigator,
    doc = typeof document === 'undefined' ? undefined : document,
    urlApi = typeof URL === 'undefined' ? undefined : URL,
    FileCtor = typeof File === 'undefined' ? undefined : File,
    BlobCtor = typeof Blob === 'undefined' ? undefined : Blob,
    native = isNativeShell(),
  } = deps;

  const text = exportText(payload);
  if (!assertNoInlineImages(text)) {
    // Refusing beats quietly putting picture data on a clipboard.
    throw new Error('The export contained image data, which it is not supposed to. Nothing was copied.');
  }

  // Set when a route said no because the tap was spent, not because the route
  // is missing. NotAllowedError is how WebKit and Chromium both say that.
  let tapSpent = false;

  // Share sheet, only when it will actually take the file.
  if (nav && typeof nav.share === 'function' && typeof nav.canShare === 'function' && FileCtor) {
    try {
      const file = new FileCtor([text], EXPORT_FILENAME, { type: EXPORT_MIME });
      if (nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: 'Flock data export' });
        return 'shared';
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
      if (err && err.name === 'NotAllowedError') tapSpent = true;
    }
  }

  // JSON only, and the MIME is pinned right here so this can never become a way to write
  // an image to the device.
  if (!native && doc && urlApi && BlobCtor && typeof urlApi.createObjectURL === 'function') {
    try {
      const blob = new BlobCtor([text], { type: EXPORT_MIME });
      const href = urlApi.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = href;
      a.setAttribute('download', EXPORT_FILENAME);
      a.style.display = 'none';
      doc.body.appendChild(a);
      a.click();
      a.remove();
      // Revoked on a later tick: revoking synchronously has raced the click in
      // Safari and produced an empty file.
      setTimeout(() => { try { urlApi.revokeObjectURL(href); } catch (_) { /* already gone */ } }, 30000);
      return 'downloaded';
    } catch (_) { /* fall through to the clipboard */ }
  }

  // 3. The clipboard. No permission, no plugin, no file system.
  if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(text);
      return 'copied';
    } catch (err) {
      if (!(err && err.name === 'NotAllowedError')) throw err;
      tapSpent = true;
    }
  }

  // Nothing was delivered, and at least one route only wanted a fresh tap.
  if (tapSpent) return 'needs-tap';

  // Written for the person: the way out is a browser, and a retry here would
  // only spend another export from the hourly allowance on the same dead end.
  const err = new Error('Your data could not be saved on this device. Try again from a browser.');
  err.userFacing = true;
  throw err;
}
