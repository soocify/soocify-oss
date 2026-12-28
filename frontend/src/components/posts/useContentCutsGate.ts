'use client';

import { useState } from 'react';

/**
 * Hold an action behind the cuts dialog. `gate(action)` runs it at once when nothing
 * will be cut; otherwise it waits for "Continue anyway".
 */
export function useContentCutsGate(cuts: string[]) {
  const [pending, setPending] = useState<null | (() => void)>(null);

  const gate = (action: () => void) => {
    if (cuts.length === 0) {
      action();
      return;
    }
    setPending(() => action);
  };

  return {
    gate,
    dialogProps: {
      open: pending !== null,
      cuts,
      onCancel: () => setPending(null),
      onContinue: () => {
        const action = pending;
        setPending(null);
        action?.();
      },
    },
  };
}
