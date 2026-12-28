'use client';

import React, { useEffect, useState } from 'react';
import { Button, Modal, cn } from '@/components/ui';
import toast from '@/utils/toast';
import { ACTIONS, ActionId, comboOf, formatCombo, rebind, resetShortcuts, unbind, useKeymap } from './shortcuts';

const GROUPS = ['Playback', 'Editing', 'Clips', 'Navigation', 'View'] as const;

/** Every shortcut, and a way to change them. */
export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const keymap = useKeymap();
  const [recording, setRecording] = useState<ActionId | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecording(null);
        return;
      }
      const combo = comboOf(e);
      if (!combo) return;
      const takenFrom = rebind(recording, combo);
      if (takenFrom) {
        const label = ACTIONS.find((a) => a.id === takenFrom)?.label;
        toast.info(`${formatCombo(combo)} was taken from “${label}”.`);
      }
      setRecording(null);
    };
    // Capture, so the editor's own shortcuts never see the key being recorded.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording]);

  return (
    <Modal
      open={open}
      onClose={() => {
        setRecording(null);
        onClose();
      }}
      title="Keyboard shortcuts"
      description="Click + to add a key to an action, or × to remove one. Shortcuts never fire while you are typing."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={resetShortcuts}>
            Reset to defaults
          </Button>
          <Button onClick={onClose}>Done</Button>
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-2">
        {GROUPS.map((group) => (
          <section key={group}>
            <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{group}</h4>
            <ul className="divide-y divide-border/60">
              {ACTIONS.filter((a) => a.group === group).map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[12px] text-text">{a.label}</span>
                  <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    {keymap[a.id].map((k) => (
                      <kbd
                        key={k}
                        className="group flex items-center gap-1 rounded border border-border bg-surface-muted px-1.5 font-mono text-[11px] text-text"
                      >
                        {formatCombo(k)}
                        <button
                          type="button"
                          aria-label={`Remove ${formatCombo(k)} from ${a.label}`}
                          className="text-muted hover:text-danger"
                          onClick={() => unbind(a.id, k)}
                        >
                          ×
                        </button>
                      </kbd>
                    ))}
                    <button
                      type="button"
                      onClick={() => setRecording(recording === a.id ? null : a.id)}
                      className={cn(
                        'rounded border border-dashed px-1.5 text-[11px]',
                        recording === a.id ? 'border-brand bg-brand/15 text-text' : 'border-border text-muted hover:text-text',
                      )}
                    >
                      {recording === a.id ? 'Press a key… (Esc)' : '+'}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}
