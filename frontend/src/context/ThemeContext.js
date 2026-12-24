import React, { createContext, useState, useEffect, useContext, useCallback, useMemo, useRef } from 'react';
import { queueSync } from '../services/userSettings';

const ThemeContext = createContext();

// src/index.js reads the same two keys before the App chunk is requested, and
// src/services/userSettings.js mirrors them to the server.
const THEME_KEY = 'flock-theme';
const MODE_KEY = 'flock-theme-mode';

// Safari private mode and "block all cookies" make localStorage throw.
const readStore = (key) => {
  try { return window.localStorage.getItem(key); } catch { return null; }
};

const writeStore = (key, value) => {
  try { window.localStorage.setItem(key, value); } catch { /* not remembering is survivable */ }
};

// A clock, not the OS setting, as the settings screen says.
const isNightTime = () => {
  // Production never sets this.
  if (process.env.REACT_APP_REVIEW_FORCE_LIGHT === 'true') return false;
  const hour = new Date().getHours();
  return hour >= 20 || hour < 6;
};

const readMode = () => (readStore(MODE_KEY) === 'manual' ? 'manual' : 'auto');
const readSavedTheme = () => (readStore(THEME_KEY) === 'dark' ? 'dark' : 'light');
const resolveTheme = (mode) => (mode === 'auto' ? (isNightTime() ? 'dark' : 'light') : readSavedTheme());

const setDomTheme = (theme) => {
  try { document.documentElement.setAttribute('data-theme', theme); } catch { /* no document, no paint to fix */ }
};

const readDomTheme = () => {
  try { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
};

// At module load, before first paint.
try { setDomTheme(resolveTheme(readMode())); } catch { /* never block the app on a theme */ }

export const ThemeProvider = ({ children }) => {
  // From <html>, so the first render agrees with the first paint.
  const [theme, setTheme] = useState(readDomTheme);
  const [themeMode, setThemeMode] = useState(readMode);
  const [isNightModeActive, setIsNightModeActive] = useState(() => readMode() === 'auto' && isNightTime());

  // A ref, or every sunset would restart the watcher's interval.
  const themeRef = useRef(theme);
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

  useEffect(() => {
    if (themeMode !== 'auto') return undefined;

    const check = () => {
      const nightTime = isNightTime();
      setIsNightModeActive(nightTime);
      const wanted = nightTime ? 'dark' : 'light';
      if (themeRef.current !== wanted) applyTheme(wanted);
    };

    // The value resolved at module load can already be minutes old.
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
      // Leaving auto keeps what is on screen.
      const current = themeRef.current;
      setIsNightModeActive(false);
      writeStore(THEME_KEY, current);
      queueSync({ themeMode: 'manual', theme: current });
    }
  }, [applyTheme, setMode]);

  // When server settings are pulled.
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
