// Plain words for each way the camera can fail.

export const CAMERA_COPY = {
  deniedNative: 'Camera access is off. Turn it on in Settings > Flock, then try again.',
  deniedWeb: 'Camera access is blocked. Allow it in your browser settings, then try again.',
  noCamera: 'No camera was found on this device.',
  other: "The camera didn't start. Try again.",
};

const DENIED = new Set(['NotAllowedError', 'PermissionDeniedError']);
const NO_CAMERA = new Set(['NotFoundError', 'DevicesNotFoundError']);
// A library that reports a refusal as text (html5-qrcode hands back
// "Error getting userMedia, error = NotAllowedError: Permission denied")
// still names the error inside it.
const NAME_IN_TEXT = /\b(NotAllowedError|PermissionDeniedError|NotFoundError|DevicesNotFoundError)\b/;

/** The DOMException name behind a camera failure, or '' when there is none to read. */
export function cameraErrorName(err) {
  if (!err) return '';
  if (typeof err === 'string') {
    const m = err.match(NAME_IN_TEXT);
    return m ? m[1] : '';
  }
  if (typeof err.name === 'string' && err.name && err.name !== 'Error') return err.name;
  const m = typeof err.message === 'string' ? err.message.match(NAME_IN_TEXT) : null;
  return m ? m[1] : '';
}

/** The sentence for a camera that did not start. `native` is lib/nativeShell's answer. */
export function cameraErrorCopy(err, native) {
  const name = cameraErrorName(err);
  if (DENIED.has(name)) return native ? CAMERA_COPY.deniedNative : CAMERA_COPY.deniedWeb;
  if (NO_CAMERA.has(name)) return CAMERA_COPY.noCamera;
  return CAMERA_COPY.other;
}
