import { isNativeShell } from './nativeShell';

// A short commit, a build date, or a word someone set by hand.
const BUILD_ID = /^[\w.-]{1,40}$/;

export function readWebBuildId(doc = typeof document === 'undefined' ? null : document) {
  try {
    const tag = doc && doc.querySelector('meta[name="flock-build"]');
    const value = tag ? String(tag.getAttribute('content') || '').trim() : '';
    return BUILD_ID.test(value) ? value : null;
  } catch {
    return null;
  }
}

export const versionLine = ({ native = false, version = null, build = null, buildId = null } = {}) => {
  if (native && version) return build ? `Flock ${version} (${build})` : `Flock ${version}`;
  return buildId ? `Flock for web · ${buildId}` : 'Flock for web';
};

// What to print before iOS has answered, and on the web for good.
export const initialVersionLine = (native = isNativeShell()) => (native ? 'Flock' : versionLine({ buildId: readWebBuildId() }));

// Whether the page really sits on Capacitor's native bridge, the one iOS and Android
// inject before any script runs.
const hasNativeBridge = () => {
  try {
    return typeof window !== 'undefined' && !!((window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge) || window.androidBridge);
  } catch {
    return false;
  }
};

export async function readVersionLine({ native = isNativeShell(), bridge = hasNativeBridge(), loadApp = () => import('@capacitor/app') } = {}) {
  if (!native) return versionLine({ buildId: readWebBuildId() });
  if (!bridge) return 'Flock';
  try {
    const { App } = await loadApp();
    const info = await App.getInfo();
    return versionLine({ native: true, version: info && info.version, build: info && info.build });
  } catch {
    return 'Flock';
  }
}
