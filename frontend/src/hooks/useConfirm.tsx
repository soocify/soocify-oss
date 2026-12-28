'use client';

import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Button, Modal } from '@/components/ui';

export interface ConfirmOptions {
  title: string;
  /** The consequence, in the user's terms. Skip it when the title says everything. */
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Colours the confirm button red. For anything that removes or cannot be undone. */
  destructive?: boolean;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * Ask the user to confirm, in the application's own dialog.
 *
 *   if (!(await confirm({ title: 'Delete this post?', destructive: true })) return;
 *
 * Reads like `window.confirm` on purpose — it is a drop-in for it — but renders
 * in the app's theme instead of a browser alert stamped with the hostname. The
 * native one also blocks the whole page while it is open, which in an app that
 * receives realtime updates means everything stops until someone clicks.
 */
export function useConfirm(): ConfirmFn {
  const confirm = useContext(ConfirmContext);

  if (!confirm) {
    throw new Error('useConfirm must be used inside <ConfirmProvider>');
  }

  return confirm;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  // Held in a ref, not state: resolving is not a render, and a stale closure
  // here would leave the caller awaiting a promise that never settles.
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);

  const confirm = useCallback<ConfirmFn>((next) => {
    setOptions(next);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = (confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setOptions(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Modal
        open={!!options}
        // Dismissing by backdrop or Escape means "no", so the dialog can be
        // escaped the same way the native one can.
        onClose={() => close(false)}
        size="sm"
        title={options?.title}
        description={options?.message}
        footer={
          <>
            <Button variant="ghost" onClick={() => close(false)}>
              {options?.cancelLabel || 'Cancel'}
            </Button>
            <Button
              variant={options?.destructive ? 'danger' : 'primary'}
              onClick={() => close(true)}
              autoFocus
            >
              {options?.confirmLabel || 'Confirm'}
            </Button>
          </>
        }
      />
    </ConfirmContext.Provider>
  );
}
