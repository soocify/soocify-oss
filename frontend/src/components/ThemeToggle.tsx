'use client';

import React from 'react';
import { LightMode, DarkMode, SettingsBrightness } from '@/components/icons';
import { Tooltip } from '@/components/ui';
import { type ThemePreference, useTheme } from '@/contexts/ThemeContext';

const OPTIONS: { value: ThemePreference; label: string; icon: React.ReactNode }[] = [
  { value: 'light', label: 'Light', icon: <LightMode style={{ fontSize: 16 }} /> },
  { value: 'dark', label: 'Dark', icon: <DarkMode style={{ fontSize: 16 }} /> },
  { value: 'system', label: 'System', icon: <SettingsBrightness style={{ fontSize: 16 }} /> },
];

/**
 * Same three choices as Settings → Appearance, always visible: the highlighted one is
 * what is in use now, so there is no guessing which way a click will flip it.
 */
export default function ThemeToggle() {
  const { preference, setPreference } = useTheme();

  return (
    <div
      role="radiogroup"
      aria-label="Colour theme"
      className="inline-flex items-center gap-0.5 rounded-full border border-border bg-surface-muted p-0.5"
    >
      {OPTIONS.map((opt) => {
        const selected = preference === opt.value;
        return (
          // Below and right-aligned: it sits in a top-right corner, where a tooltip above
          // or centred would be cut off by the edge of the window.
          <Tooltip key={opt.value} title={`${opt.label} theme`} side="bottom" align="end">
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${opt.label} theme`}
              onClick={() => setPreference(opt.value)}
              className={`grid size-7 cursor-pointer place-items-center rounded-full transition-colors ${
                selected
                  ? 'bg-brand text-white shadow-sm'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              {opt.icon}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
