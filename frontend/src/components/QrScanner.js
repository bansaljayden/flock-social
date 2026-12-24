import React, { useCallback, useEffect, useRef, useState } from 'react';
import Icons from './ui/Icons';
import { friendCodeFrom } from '../lib/friendCode';
import { cameraErrorName } from '../lib/cameraErrorCopy';

// html5-qrcode empties this element before every start, so nothing React renders may live inside
// it.
export const QR_READER_ID = 'flock-qr-reader';

// clear() empties the element, so it is only for the scanner still named here.
let readerHolder = null;
const releaseReader = (scanner) => {
  if (readerHolder !== scanner) return;
  readerHolder = null;
  try { scanner.clear(); } catch { /* already empty */ }
};

const DECODE_SCALE = 2;
// Of the viewfinder's shorter side.
const BOX_SHARE = 0.7;
const FPS = 12;
// How long a passing line and the answer stay.
const PASSING_MS = 2500;
const DONE_MS = 1200;

// Asked for before anybody taps Scan; a warm that fails just means the tap fetches it.
export const warmQrDecoder = () => import('html5-qrcode').catch(() => {});

const VIDEO = { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } };

const DENIED = new Set(['NotAllowedError', 'PermissionDeniedError']);
const NO_CAMERA = new Set(['NotFoundError', 'DevicesNotFoundError']);
const isChunkError = (err) => err?.name === 'ChunkLoadError'
  || /Loading chunk|dynamically imported module/i.test(err?.message || '');

const glassButton = {
  minHeight: '44px',
  padding: '0 18px',
  borderRadius: 'var(--r-pill)',
  border: '1px solid rgba(255,255,255,0.28)',
  background: 'rgba(255,255,255,0.14)',
  color: '#ffffff',
  fontSize: 'var(--t-body)',
  fontWeight: '600',
  cursor: 'pointer',
};
const solidButton = {
  ...glassButton,
  border: 'none',
  background: '#ffffff',
  color: '#1e293b',
};

export default function QrScanner({
  DialogBehavior,
  myFriendCode,
  native,
  onAdd,
  onClose,
  onOpenSettings,
  onTypeCode,
}) {
  // 'starting' | 'live' | 'wrong' | 'own' | 'adding' | 'done' | 'refused'
  // | 'denied' | 'noCamera' | 'failed' | 'loadFailed' | 'paused'
  const [phase, setPhase] = useState('starting');
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [answer, setAnswer] = useState('');
  // The guide square follows the decode box as the library measured it.
  const [guideSide, setGuideSide] = useState(null);

  const sessionRef = useRef(0);
  const scannerRef = useRef(null);
  const mountedRef = useRef(false);
  const busyRef = useRef(false);
  const passingTimerRef = useRef(null);
  const doneTimerRef = useRef(null);
  // A hidden page takes the camera away; coming back turns it on only when it was on.
  const wantCameraRef = useRef(false);
  const resumeOnVisibleRef = useRef(false);

  // The library holds the decode callback from the start that registered it.
  const latest = useRef({});
  latest.current = { myFriendCode, onAdd, onClose, onTypeCode };

  const stopCamera = useCallback(async () => {
    // This is what reaches a start still in flight.
    sessionRef.current += 1;
    wantCameraRef.current = false;
    const scanner = scannerRef.current;
    scannerRef.current = null;
    if (!scanner) return;
    try { await scanner.stop(); } catch { /* not running yet, or already stopped */ }
    releaseReader(scanner);
  }, []);

  const passing = useCallback((kind) => {
    setPhase((now) => (now === 'live' || now === 'wrong' || now === 'own' ? kind : now));
    if (passingTimerRef.current) clearTimeout(passingTimerRef.current);
    passingTimerRef.current = setTimeout(() => {
      passingTimerRef.current = null;
      setPhase((now) => (now === kind ? 'live' : now));
    }, PASSING_MS);
  }, []);

  const onDecoded = useCallback((text) => {
    if (busyRef.current) return;
    const code = friendCodeFrom(typeof text === 'string' ? text : '');
    if (!code) { passing('wrong'); return; }
    const mine = latest.current.myFriendCode;
    if (mine && code === mine) { passing('own'); return; }
    busyRef.current = true;
    if (passingTimerRef.current) { clearTimeout(passingTimerRef.current); passingTimerRef.current = null; }
    setPhase('adding');
    stopCamera();
    Promise.resolve()
      .then(() => latest.current.onAdd(code))
      .then((result) => {
        if (!mountedRef.current) return;
        if (result && result.close) { latest.current.onClose(); return; }
        setAnswer((result && result.message) || '');
        if (result && result.ok) {
          setPhase('done');
          doneTimerRef.current = setTimeout(() => latest.current.onClose(), DONE_MS);
          return;
        }
        busyRef.current = false;
        setPhase('refused');
      })
      .catch(() => {
        if (!mountedRef.current) return;
        busyRef.current = false;
        setAnswer("That didn't go through. Try again.");
        setPhase('refused');
      });
  }, [passing, stopCamera]);

  const startCamera = useCallback(async () => {
    const session = sessionRef.current + 1;
    sessionRef.current = session;
    const stillOpen = () => sessionRef.current === session && mountedRef.current;
    wantCameraRef.current = true;
    busyRef.current = false;
    setAnswer('');
    setPhase('starting');

    // No camera API at all: the code field is the way in.
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      wantCameraRef.current = false;
      latest.current.onTypeCode('unsupported');
      return;
    }

    let lib;
    try {
      lib = await import('html5-qrcode');
    } catch (err) {
      if (!stillOpen()) return;
      wantCameraRef.current = false;
      setPhase(isChunkError(err) ? 'loadFailed' : 'failed');
      return;
    }
    if (!stillOpen()) return;

    const { Html5Qrcode, Html5QrcodeSupportedFormats } = lib;
    let scanner;
    try {
      scanner = new Html5Qrcode(QR_READER_ID, {
        verbose: false,
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        useBarCodeDetectorIfSupported: true,
      });
    } catch {
      wantCameraRef.current = false;
      setPhase('failed');
      return;
    }
    scannerRef.current = scanner;
    readerHolder = scanner;

    const config = (withVideo) => ({
      fps: FPS,
      disableFlip: true,
      qrbox: (width, height) => {
        const side = Math.max(50, Math.round(Math.min(width, height) * BOX_SHARE));
        setGuideSide(side / DECODE_SCALE);
        return { width: side, height: side };
      },
      ...(withVideo ? { videoConstraints: VIDEO } : {}),
    });

    let failure = null;
    try {
      await scanner.start({ facingMode: 'environment' }, config(true), onDecoded, () => {});
    } catch (err) {
      failure = err;
    }
    // A camera that refused the sharper stream is asked once more, unless the refusal was the
    // person's.
    if (failure && stillOpen() && !DENIED.has(cameraErrorName(failure)) && !NO_CAMERA.has(cameraErrorName(failure))) {
      failure = null;
      try {
        await scanner.start({ facingMode: 'environment' }, config(false), onDecoded, () => {});
      } catch (err) {
        failure = err;
      }
    }

    if (!stillOpen()) {
      try { await scanner.stop(); } catch { /* it never got going */ }
      if (scannerRef.current === scanner) scannerRef.current = null;
      releaseReader(scanner);
      return;
    }
    if (failure) {
      if (scannerRef.current === scanner) scannerRef.current = null;
      wantCameraRef.current = false;
      const name = cameraErrorName(failure);
      setPhase(DENIED.has(name) ? 'denied' : NO_CAMERA.has(name) ? 'noCamera' : 'failed');
      return;
    }
    setPhase('live');
  }, [onDecoded]);

  useEffect(() => {
    mountedRef.current = true;
    startCamera();
    return () => {
      mountedRef.current = false;
      if (passingTimerRef.current) clearTimeout(passingTimerRef.current);
      if (doneTimerRef.current) clearTimeout(doneTimerRef.current);
      stopCamera();
    };
  }, [startCamera, stopCamera]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (wantCameraRef.current) {
          resumeOnVisibleRef.current = true;
          stopCamera();
          setPhase('paused');
        }
        return;
      }
      if (resumeOnVisibleRef.current && mountedRef.current) {
        resumeOnVisibleRef.current = false;
        startCamera();
        return;
      }
      // Back from Settings: a camera allowed there starts without closing the scanner.
      if (phaseRef.current === 'denied' && mountedRef.current) startCamera();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [startCamera, stopCamera]);

  const close = () => { stopCamera(); onClose(); };
  const typeInstead = () => { stopCamera(); onTypeCode('asked'); };

  const looking = phase === 'starting' || phase === 'live' || phase === 'wrong' || phase === 'own' || phase === 'paused';
  const status = (() => {
    switch (phase) {
      case 'starting': return 'Starting the camera.';
      case 'live': return "Point your camera at a friend's Flock code.";
      case 'wrong': return "That isn't a Flock code.";
      case 'own': return "That's your own code.";
      case 'adding': return 'Adding…';
      case 'done':
      case 'refused': return answer || "That didn't go through. Try again.";
      case 'denied': return native
        ? "Flock can't use the camera."
        : "Flock can't use the camera. Allow it in your browser settings, then try again.";
      case 'noCamera': return 'No camera was found on this device.';
      case 'loadFailed': return "Couldn't load the scanner. Check your connection and try again.";
      case 'paused': return 'Paused.';
      default: return "The camera didn't start.";
    }
  })();

  let action = null;
  if (phase === 'denied' && native && onOpenSettings) {
    action = <button type="button" className="hit44" onClick={onOpenSettings} style={solidButton}>Open Settings</button>;
  } else if (phase === 'denied' || phase === 'failed' || phase === 'loadFailed') {
    action = <button type="button" className="hit44" onClick={startCamera} style={solidButton}>Try again</button>;
  } else if (phase === 'refused') {
    action = <button type="button" className="hit44" onClick={startCamera} style={solidButton}>Scan again</button>;
  }

  return (
    <div
      data-testid="qr-scanner"
      style={{ position: 'fixed', inset: 0, zIndex: 9999, backgroundColor: '#000', display: 'flex', flexDirection: 'column', boxSizing: 'border-box', paddingBottom: 'var(--cb-height, 0px)', color: '#ffffff' }}
    >
      <DialogBehavior onClose={close} label="Scan a Flock code" />
      {/* The library's own shading and corners would double the guide square below. */}
      <style>{`
        #${QR_READER_ID} #qr-shaded-region { display: none !important; }
        #${QR_READER_ID} video { display: block; }
      `}</style>

      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3, display: 'flex', alignItems: 'center', gap: '8px', padding: 'calc(12px + var(--safe-top)) 16px 12px' }}>
        <button type="button" aria-label="Close the scanner" className="hit44" onClick={close} style={{ width: '44px', height: '44px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(0,0,0,0.5)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          {Icons.x('#ffffff', 20)}
        </button>
        <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', letterSpacing: '-0.005em', color: '#ffffff' }}>Scan a Flock code</h2>
      </div>

      <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
        {/* Laid out at DECODE_SCALE times the width and drawn back at the stage's width. */}
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 0,
            top: '50%',
            width: `${DECODE_SCALE * 100}%`,
            transform: `translateY(-${50 / DECODE_SCALE}%) scale(${1 / DECODE_SCALE})`,
            transformOrigin: 'top left',
          }}
        >
          <div id={QR_READER_ID} />
        </div>
        {looking && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: guideSide ? `${guideSide}px` : 'min(70vw, 300px)',
              height: guideSide ? `${guideSide}px` : 'min(70vw, 300px)',
              transform: 'translate(-50%, -50%)',
              borderRadius: 'var(--r-xl)',
              border: '2px solid rgba(255,255,255,0.9)',
              boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)',
              opacity: phase === 'starting' || phase === 'paused' ? 0.5 : 1,
              pointerEvents: 'none',
            }}
          />
        )}
      </div>

      <div style={{ position: 'relative', zIndex: 3, padding: '16px 16px calc(16px + var(--safe-bottom))', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', textAlign: 'center' }}>
        <p role="status" aria-live="polite" style={{ margin: 0, minHeight: '44px', display: 'flex', alignItems: 'center', fontSize: 'var(--t-body)', fontWeight: '600', lineHeight: 1.4, color: '#ffffff', maxWidth: '340px' }}>{status}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '10px' }}>
          {action}
          {phase !== 'adding' && phase !== 'done' && (
            <button type="button" className="hit44" onClick={typeInstead} style={glassButton}>Type the code instead</button>
          )}
        </div>
      </div>
    </div>
  );
}
