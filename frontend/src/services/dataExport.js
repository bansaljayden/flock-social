
import { isNativeShell } from '../lib/nativeShell';

export const EXPORT_FILENAME = 'flock-data-export.json';
export const EXPORT_MIME = 'application/json';

export function exportText(payload) {
  return JSON.stringify(payload, null, 2);
}

// The export must never carry image bytes.
export function assertNoInlineImages(text) {
  return !/"data:image\//.test(text);
}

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
    throw new Error('The export contained image data, which it is not supposed to. Nothing was copied.');
  }

  // A route said no because the tap was spent (NotAllowedError), not because it is missing.
  let tapSpent = false;

  // Only when it will take the file.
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

  // JSON only, with the MIME pinned here, so this can never write an image to the device.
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
      // On a later tick: revoking at once has raced the click in Safari and saved an empty file.
      setTimeout(() => { try { urlApi.revokeObjectURL(href); } catch (_) { /* already gone */ } }, 30000);
      return 'downloaded';
    } catch (_) { /* fall through to the clipboard */ }
  }

  // No permission, no plugin, no file system.
  if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(text);
      return 'copied';
    } catch (err) {
      if (!(err && err.name === 'NotAllowedError')) throw err;
      tapSpent = true;
    }
  }

  if (tapSpent) return 'needs-tap';

  // A retry here would only spend another export from the hourly allowance.
  const err = new Error('Your data could not be saved on this device. Try again from a browser.');
  err.userFacing = true;
  throw err;
}
