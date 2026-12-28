'use client';

import React, { useEffect, useMemo, useState } from 'react';
import api from '@/services/api';
import { Add, ArrowDownward, ArrowUpward, DeleteOutline } from '@/components/icons';
import { Alert, Button, IconButton, Input, Modal, Select } from '@/components/ui';
import { LeadSettings, LeadStage, STAGE_COLORS, StageColor, StageKind, setLeadSettings } from './leadStages';

/** A stage being edited: `key` is empty until the server gives it one. `uid` keeps React rows stable. */
type DraftStage = LeadStage & { uid: string };

const COLOR_ORDER = Object.keys(STAGE_COLORS) as StageColor[];
const KIND_LABEL: Record<StageKind, string> = { open: 'In progress', won: 'Won (a sale)', lost: 'Lost' };

let uidSeq = 0;
const uid = () => `u${++uidSeq}`;

/**
 * Pipeline stages: add, rename, recolour, reorder and remove the stages leads move
 * through. Automations live on the workflow canvas (WorkflowBuilder).
 */
export function PipelineSettingsModal({
  open,
  onClose,
  settings,
  counts,
  canManage,
}: {
  open: boolean;
  onClose: () => void;
  settings: LeadSettings;
  counts: Record<string, number> | null;
  canManage: boolean;
}) {
  const [stages, setStages] = useState<DraftStage[]>([]);
  const [moveTo, setMoveTo] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStages(settings.stages.map((s) => ({ ...s, uid: uid() })));
    setMoveTo('');
    setError(null);
  }, [open, settings]);

  // Saved stages that were removed and still hold leads: their leads need a new home.
  const orphaned = useMemo(() => {
    const kept = new Set(stages.map((s) => s.key).filter(Boolean));
    return settings.stages.filter((s) => !kept.has(s.key) && (counts?.[s.key] ?? 0) > 0);
  }, [stages, settings.stages, counts]);
  const savedStages = stages.filter((s) => s.key);

  const patchStage = (i: number, patch: Partial<DraftStage>) =>
    setStages((list) => list.map((s, n) => (n === i ? { ...s, ...patch } : s)));
  const moveStage = (i: number, by: -1 | 1) =>
    setStages((list) => {
      const next = [...list];
      const [item] = next.splice(i, 1);
      next.splice(i + by, 0, item);
      return next;
    });
  const addStage = () => {
    const used = new Set(stages.map((s) => s.color));
    const color = COLOR_ORDER.find((c) => !used.has(c)) ?? 'slate';
    // New stages go before the won/lost stages.
    const at = stages.findIndex((s) => s.kind !== 'open');
    const stage: DraftStage = { uid: uid(), key: '', label: '', color, kind: 'open' };
    setStages((list) => (at === -1 ? [...list, stage] : [...list.slice(0, at), stage, ...list.slice(at)]));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (stages.some((s) => !s.label.trim())) throw new Error('Every stage needs a name.');
      if (orphaned.length && !moveTo) throw new Error('Choose where the leads in removed stages should go.');
      const { data } = await api.updateInboxLeadSettings({
        stages: stages.map(({ uid: _u, key, ...rest }) => ({ ...(key ? { key } : {}), ...rest, label: rest.label.trim() })),
        ...(orphaned.length ? { moveRemovedTo: moveTo } : {}),
      });
      setLeadSettings(data);
      onClose();
    } catch (err: any) {
      const message = err?.response?.data?.message ?? err?.message;
      setError(Array.isArray(message) ? message.join(', ') : message || 'Could not save the pipeline');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Pipeline stages"
      description="The stages your leads move through, in board order."
      footer={
        <>
          <Button onClick={onClose}>{canManage ? 'Cancel' : 'Close'}</Button>
          {canManage && (
            <Button variant="primary" onClick={save} loading={saving}>
              Save
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && (
          <Alert tone="danger" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {!canManage && <Alert tone="info">Only workspace admins can change the pipeline.</Alert>}

        <div className="flex flex-col gap-2">
            <p className="text-[13px] text-muted">
              New leads start in the first stage. Mark the stages that end a deal as Won or Lost, so they are left out of the
              open pipeline value.
            </p>
            {stages.map((stage, i) => {
              const color = STAGE_COLORS[stage.color] ?? STAGE_COLORS.slate;
              const count = stage.key ? counts?.[stage.key] ?? 0 : 0;
              return (
                <div key={stage.uid} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
                  <div className="flex flex-col">
                    <IconButton label="Move up" className="h-5 w-6" disabled={!canManage || i === 0} onClick={() => moveStage(i, -1)}>
                      <ArrowUpward fontSize="small" />
                    </IconButton>
                    <IconButton
                      label="Move down"
                      className="h-5 w-6"
                      disabled={!canManage || i === stages.length - 1}
                      onClick={() => moveStage(i, 1)}
                    >
                      <ArrowDownward fontSize="small" />
                    </IconButton>
                  </div>
                  <div role="radiogroup" aria-label="Colour" className="flex gap-1">
                    {COLOR_ORDER.map((c) => (
                      <button
                        key={c}
                        type="button"
                        role="radio"
                        aria-checked={stage.color === c}
                        aria-label={c}
                        title={c}
                        disabled={!canManage}
                        onClick={() => patchStage(i, { color: c })}
                        className={`h-4 w-4 rounded-full ${STAGE_COLORS[c].dot} ${
                          stage.color === c ? 'ring-2 ring-offset-2 ring-offset-surface ring-current ' + STAGE_COLORS[c].text : 'opacity-50 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                  <Input
                    aria-label="Stage name"
                    placeholder={i === 0 ? 'e.g. New' : 'e.g. Site visit'}
                    value={stage.label}
                    maxLength={40}
                    disabled={!canManage}
                    onChange={(e) => patchStage(i, { label: e.target.value })}
                    fieldClassName="min-w-[160px] flex-1"
                    icon={<span className={`h-2 w-2 rounded-full ${color.dot}`} aria-hidden />}
                  />
                  <Select
                    aria-label="Kind"
                    value={stage.kind}
                    disabled={!canManage}
                    onChange={(e) => patchStage(i, { kind: e.target.value as StageKind })}
                    fieldClassName="w-[150px]"
                  >
                    {(Object.keys(KIND_LABEL) as StageKind[]).map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABEL[k]}
                      </option>
                    ))}
                  </Select>
                  <span className="w-16 text-right text-[12px] text-muted">
                    {stage.key ? `${count} lead${count === 1 ? '' : 's'}` : 'new'}
                  </span>
                  <IconButton
                    label={`Remove ${stage.label || 'stage'}`}
                    disabled={!canManage || stages.length === 1}
                    onClick={() => setStages((list) => list.filter((_, n) => n !== i))}
                  >
                    <DeleteOutline fontSize="small" />
                  </IconButton>
                </div>
              );
            })}
            {canManage && stages.length < 12 && (
              <Button variant="ghost" size="sm" onClick={addStage} className="self-start">
                <Add fontSize="small" /> Add stage
              </Button>
            )}
            {orphaned.length > 0 && (
              <div className="mt-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-[13px]">
                <p className="mb-2 text-text">
                  {orphaned.map((s) => `${s.label} (${counts?.[s.key] ?? 0})`).join(', ')} still{' '}
                  {orphaned.length === 1 ? 'has' : 'have'} leads. Move them to:
                </p>
                <Select aria-label="Move leads to" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} fieldClassName="w-[220px]">
                  <option value="">Choose a stage…</option>
                  {savedStages.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
      </div>
    </Modal>
  );
}
