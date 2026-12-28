'use client';

import React, { useState } from 'react';
import { Button, Input } from '@/components/ui';
import { Close as CloseIcon, Edit as EditIcon } from '@/components/icons';
import api from '@/services/api';
import { useConfirm } from '@/hooks/useConfirm';

export type SetChip = { id: string; name: string; hashtags: string[]; isOverPlanLimit?: boolean };

const MIN_TAGS = 3;

/**
 * Saved sets as chips: click to add one to the post, pencil to edit, × to delete.
 * The pencil and × only show to roles that hold the matching permission.
 */
export default function HashtagSetChips({
  sets,
  activeTags,
  onApply,
  onRemove,
  canEdit,
  canDelete,
  onChanged,
}: {
  sets: SetChip[];
  /** Tags currently in the post: a set whose tags are all there shows as selected. */
  activeTags: string[];
  onApply: (set: SetChip) => void;
  /** Take these tags back out of the post (a selected set was clicked again). */
  onRemove: (tags: string[]) => void;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const confirm = useConfirm();
  const [editing, setEditing] = useState<SetChip | null>(null);
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bare = (t: string) => t.replace(/^#+/, '').trim().toLowerCase();
  // Tags may arrive as "#a #b" in one item as well as one per item, so split them all.
  const present = new Set(activeTags.flatMap((t) => t.split(/[\s,]+/)).map(bare).filter(Boolean));

  const parsed = Array.from(
    new Set(tags.split(/[\s,]+/).map((t) => t.replace(/^#+/, '').toLowerCase()).filter(Boolean)),
  );

  const startEdit = (set: SetChip) => {
    setEditing(set);
    setName(set.name);
    setTags(set.hashtags.map((t) => `#${t}`).join(' '));
    setError(null);
  };

  const save = async () => {
    if (!editing) return;
    if (!name.trim()) return setError('Give these hashtags a name');
    if (parsed.length < MIN_TAGS) return setError(`Saved hashtags need at least ${MIN_TAGS} hashtags`);
    setBusy(true);
    try {
      await api.updateHashtagSet(editing.id, { name: name.trim(), hashtags: parsed });
      setEditing(null);
      await onChanged();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save the hashtags');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (set: SetChip) => {
    if (!(await confirm({ title: `Delete the saved hashtags "${set.name}"?`, confirmLabel: 'Delete', destructive: true }))) return;
    await api.deleteHashtagSet(set.id).catch(() => undefined);
    await onChanged();
  };

  const isSelected = (set: SetChip) =>
    !set.isOverPlanLimit && set.hashtags.length > 0 && set.hashtags.every((t) => present.has(bare(t)));

  // Clicking a selected set again undoes it, but keeps tags another selected set still needs.
  const toggle = (set: SetChip) => {
    if (!isSelected(set)) return onApply(set);
    const keep = new Set(sets.filter((o) => o.id !== set.id && isSelected(o)).flatMap((o) => o.hashtags).map(bare));
    onRemove(set.hashtags.map(bare).filter((t) => !keep.has(t)));
  };

  const editor = editing && (
      <div className="mt-3 rounded-xl border border-border p-3">
        <Input
          fieldClassName="mb-2"
          aria-label="Set name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          fieldClassName="mb-2"
          aria-label="Hashtags in this set"
          placeholder="#marketing #saas #launch"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), save())}
        />
        <div className="flex gap-2">
          <Button variant="primary" onClick={save} loading={busy}>
            Save
          </Button>
          <Button onClick={() => setEditing(null)}>Cancel</Button>
        </div>
        {error && <p className="mt-1.5 text-xs text-danger">{error}</p>}
      </div>
  );

  return (
    <>
    <div className="mt-1 flex flex-wrap gap-2">
      {sets.map((set) => {
        const over = Boolean(set.isOverPlanLimit);
        const selected = isSelected(set);
        return (
          <span
            key={set.id}
            className={`inline-flex items-center rounded-full border text-[13px] ${
              over
                ? 'border-dashed border-border text-text-subtle'
                : selected
                  ? 'border-brand bg-brand text-surface'
                  : 'border-border text-text'
            }`}
          >
            <button
              type="button"
              disabled={over}
              aria-pressed={selected}
              onClick={() => toggle(set)}
              className={`rounded-full py-1 pl-3 ${canEdit || canDelete ? 'pr-1' : 'pr-3'} ${
                over ? 'cursor-not-allowed' : selected ? '' : 'hover:bg-surface-sunken'
              }`}
            >
              {selected && '✓ '}{set.name}
            </button>
            {canEdit && !over && (
              <button
                type="button"
                aria-label={`Edit ${set.name}`}
                onClick={() => startEdit(set)}
                className={`px-1 ${selected ? 'text-surface/80 hover:text-surface' : 'text-text-muted hover:text-text'}`}
              >
                <EditIcon sx={{ fontSize: 14 }} />
              </button>
            )}
            {canDelete && (
              <button
                type="button"
                aria-label={`Delete ${set.name}`}
                onClick={() => remove(set)}
                className={`pl-0.5 pr-2 ${selected ? 'text-surface/80 hover:text-surface' : 'text-text-muted hover:text-danger'}`}
              >
                <CloseIcon sx={{ fontSize: 14 }} />
              </button>
            )}
          </span>
        );
      })}
    </div>
    {editor}
    </>
  );
}
