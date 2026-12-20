import React, { createContext, useState, useEffect, useContext, useCallback, useMemo, useRef } from 'react';
import { queueSync } from '../services/userSettings';

const ThemeContext = createContext();

// src/index.js resolves the theme from these same two keys before the App chunk is even
// requested, and src/services/userSettings.js mirrors them to the server.
const THEME_KEY = 'flock-theme';
const MODE_KEY = 'flock-theme-mode';

// Safari private mode and "block all cookies" make localStorage itself throw on access,
// not just return null.
const readStore = (key) => {
  try { return window.localStorage.getItem(key); } catch { return null; }
};

const writeStore = (key, value) => {
  try { window.localStorage.setItem(key, value); } catch { /* not remembering is survivable */ }
};

// Auto mode is a CLOCK, not the OS setting, and the settings screen says so out loud
// ("Auto dark at 8 PM, light at 6 AM").
const isNightTime = () => {
  // Production never sets the flag.
  if (process.env.REACT_APP_REVIEW_FORCE_LIGHT === 'true') return false;
  const hour = new Date().getHours();
  return hour >= 20 || hour < 6;
};

// Both values are validated rather than trusted.
const readMode = () => (readStore(MODE_KEY) === 'manual' ? 'manual' : 'auto');
const readSavedTheme = () => (readStore(THEME_KEY) === 'dark' ? 'dark' : 'light');
const resolveTheme = (mode) => (mode === 'auto' ? (isNightTime() ? 'dark' : 'light') : readSavedTheme());

const setDomTheme = (theme) => {
  try { document.documentElement.setAttribute('data-theme', theme); } catch { /* no document, no paint to fix */ }
};

const readDomTheme = () => {
  try { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
};

// Applied at module load, which is before the provider's first render and therefore
// before first paint.
try { setDomTheme(resolveTheme(readMode())); } catch { /* never block the app on a theme */ }

export const ThemeProvider = ({ children }) => {
  // Seeded from the attribute that is already on <html>, so the first render
  // agrees with the first paint instead of correcting it one frame later.
  const [theme, setTheme] = useState(readDomTheme);
  const [themeMode, setThemeMode] = useState(readMode);
  const [isNightModeActive, setIsNightModeActive] = useState(() => readMode() === 'auto' && isNightTime());

  // The auto-mode watcher needs the current theme without listing it as a dependency,
  // otherwise every sunset tears the interval down and restarts its 60 second phase.
  const themeRef = useRef(theme);
  // The settings listener below reads the mode on screen without re-running.
  const themeModeRef = useRef(themeMode);
  const setMode = useCallback((mode) => {
    themeModeRef.current = mode;
    setThemeMode(mode);
  }, []);

  const applyTheme = useCallback((newTheme) => {
    themeRef.current = newTheme;
    setTheme(newTheme);
    setDomTheme(newTheme);
  }, []);

  // Auto mode: follow the clock.
  useEffect(() => {
    if (themeMode !== 'auto') return undefined;

    const check = () => {
      const nightTime = isNightTime();
      setIsNightModeActive(nightTime);
      const wanted = nightTime ? 'dark' : 'light';
      if (themeRef.current !== wanted) applyTheme(wanted);
    };

    // Run once immediately: on a slow cold start the value resolved at module
    // load can already be minutes old.
    check();

    const interval = setInterval(check, 60000);

    // A backgrounded WebView freezes its timers.
    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
    };
  }, [themeMode, applyTheme]);

  const toggleTheme = useCallback(() => {
    const newTheme = themeRef.current === 'light' ? 'dark' : 'light';
    setMode('manual');
    setIsNightModeActive(false);
    applyTheme(newTheme);
    writeStore(THEME_KEY, newTheme);
    writeStore(MODE_KEY, 'manual');
    queueSync({ theme: newTheme, themeMode: 'manual' });
  }, [applyTheme, setMode]);

  const setAutoMode = useCallback((auto) => {
    const newMode = auto ? 'auto' : 'manual';
    setMode(newMode);
    writeStore(MODE_KEY, newMode);

    if (auto) {
      const nightTime = isNightTime();
      setIsNightModeActive(nightTime);
      applyTheme(nightTime ? 'dark' : 'light');
      queueSync({ themeMode: 'auto' });
    } else {
      // Leaving auto keeps whatever is on screen right now as the manual
      // choice, so the lights do not change under the user's hands.
      const current = themeRef.current;
      setIsNightModeActive(false);
      writeStore(THEME_KEY, current);
      queueSync({ themeMode: 'manual', theme: current });
    }
  }, [applyTheme, setMode]);

  // Re-apply theme settings when the user logs in and server settings are pulled.
  useEffect(() => {
    const onSync = (e) => {
      const pulled = (e && e.detail) || {};
      const savedMode = pulled.themeMode === 'manual' || pulled.themeMode === 'auto' ? pulled.themeMode : themeModeRef.current;
      setMode(savedMode);
      if (savedMode === 'auto') {
        const nightTime = isNightTime();
        setIsNightModeActive(nightTime);
        applyTheme(nightTime ? 'dark' : 'light');
      } else {
        setIsNightModeActive(false);
        applyTheme(pulled.theme === 'dark' || pulled.theme === 'light' ? pulled.theme : themeRef.current);
      }
    };
    window.addEventListener('flock-settings-loaded', onSync);
    return () => window.removeEventListener('flock-settings-loaded', onSync);
  }, [applyTheme, setMode]);

  const value = useMemo(() => ({
    theme,
    themeMode,
    isNightModeActive,
    toggleTheme,
    setAutoMode,
    isDark: theme === 'dark',
  }), [theme, themeMode, isNightModeActive, toggleTheme, setAutoMode]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return context;
};
