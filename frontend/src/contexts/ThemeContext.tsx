'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';

/** The two modes anything can actually be painted in. */
export type ThemeMode = 'light' | 'dark';
export type ThemePreference = ThemeMode | 'system';

interface ThemeContextType {
  mode: ThemeMode; // resolved mode actually applied
  preference: ThemePreference; // user's chosen preference
  toggleTheme: () => void;
  setPreference: (pref: ThemePreference) => void;
}

const PREFERENCE_KEY = 'socify_theme_preference';
const LEGACY_KEY = 'socify_theme';

const ThemeContext = createContext<ThemeContextType>({
  mode: 'light',
  preference: 'system',
  toggleTheme: () => {},
  setPreference: () => {},
});

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return context;
};

const getSystemMode = (): ThemeMode =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>('system');
  const [mode, setMode] = useState<ThemeMode>('light');
  const [mounted, setMounted] = useState(false);

  // Load the saved preference (falling back to the legacy light/dark key), then
  // resolve the actual mode.
  useEffect(() => {
    setMounted(true);
    const saved = localStorage.getItem(PREFERENCE_KEY) as ThemePreference | null;
    const legacy = localStorage.getItem(LEGACY_KEY) as ThemeMode | null;
    const initial: ThemePreference =
      saved && ['light', 'dark', 'system'].includes(saved)
        ? saved
        : legacy === 'light' || legacy === 'dark'
          ? legacy
          : 'system';
    setPreferenceState(initial);
    setMode(initial === 'system' ? getSystemMode() : initial);
  }, []);

  /**
   * Mirror the mode onto <html>.
   *
   * The design tokens live in CSS custom properties that switch on the `.dark`
   * class, and `data-theme` lets an explicit choice beat the OS preference in
   * the stylesheet's own media query. `colorScheme` is what makes the browser's
   * own chrome — scrollbars, form controls, the page behind the app — follow.
   */
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('dark', mode === 'dark');
    document.documentElement.setAttribute('data-theme', mode);
    document.documentElement.style.colorScheme = mode;
  }, [mode]);

  // When following the system, react to OS-level theme changes live.
  useEffect(() => {
    if (preference !== 'system' || typeof window === 'undefined') return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => setMode(getSystemMode());
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, [preference]);

  const setPreference = (pref: ThemePreference) => {
    setPreferenceState(pref);
    localStorage.setItem(PREFERENCE_KEY, pref);
    const resolved = pref === 'system' ? getSystemMode() : pref;
    setMode(resolved);
    // Keep the legacy key in sync for anything still reading it.
    localStorage.setItem(LEGACY_KEY, resolved);
  };

  // Top-bar quick toggle: flip between light and dark explicitly.
  const toggleTheme = () => {
    setPreference(mode === 'light' ? 'dark' : 'light');
  };

  // Prevent flash of unstyled content
  if (!mounted) {
    return null;
  }

  return (
    <ThemeContext.Provider value={{ mode, preference, toggleTheme, setPreference }}>
      {children}
    </ThemeContext.Provider>
  );
}
