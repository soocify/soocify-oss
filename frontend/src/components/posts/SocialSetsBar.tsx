'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import api from '@/services/api';
import toast from '@/utils/toast';
import { Button, Input, Modal, Spinner, cn } from '@/components/ui';
import { PlatformIcon, getPlatformColor } from '@/config/platforms';

export interface SocialSet {
  id: string;
  name: string;
  color: string;
  emoji: string | null;
  accountIds: string[];
}

export interface SetAccount {
  id: string;
  platform: string;
  accountName: string;
  disabled?: boolean;
}

const COLORS = ['#F97316', '#EF4444', '#EAB308', '#22C55E', '#14B8A6', '#3B82F6', '#8B5CF6', '#EC4899', '#64748B'];

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
const errorText = (err: any, fallback: string) => err?.response?.data?.message || err?.message || fallback;

/**
 * One-click account groups above the account picker.
 *
 * Click a set to post to exactly its accounts; hold ⌘/Ctrl or Shift to add it to the
 * current selection instead. The current selection can be saved as a new set.
 */
export function SocialSetsBar({
  accounts,
  selected,
  onSelect,
  clientId,
}: {
  /** Accounts that can take this kind of post; set members outside it are skipped. */
  accounts: SetAccount[];
  selected: string[];
  onSelect: (ids: string[]) => void;
  clientId?: string | null;
}) {
  const [sets, setSets] = useState<SocialSet[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<SocialSet | 'new' | null>(null);
  const [manageOpen, setManageOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.getSocialSets(clientId || undefined);
      setSets(Array.isArray(res.data) ? res.data : []);
    } catch {
      setSets([]);
    } finally {
      setLoaded(true);
    }
  }, [clientId]);

  useEffect(() => {
    load();
  }, [load]);

  const usable = useMemo(() => new Set(accounts.filter((a) => !a.disabled).map((a) => a.id)), [accounts]);
  const activeSet = sets.find((s) => {
    const ids = s.accountIds.filter((id) => usable.has(id));
    return ids.length > 0 && sameSet(ids, selected);
  });
  const canSaveSelection = selected.length >= 2 && !activeSet;

  const apply = (set: SocialSet, additive: boolean) => {
    const ids = set.accountIds.filter((id) => usable.has(id));
    if (!ids.length) {
      toast.error(`None of the accounts in “${set.name}” can take this kind of post.`);
      return;
    }
    const skipped = set.accountIds.length - ids.length;
    onSelect(additive ? Array.from(new Set([...selected, ...ids])) : ids);
    if (skipped > 0) toast.info(`${skipped} account${skipped === 1 ? '' : 's'} in “${set.name}” can't take this post type and ${skipped === 1 ? 'was' : 'were'} skipped.`);
  };

  if (!loaded || accounts.length < 2) return null;

  return (
    <div className="mb-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-wide text-text-muted">Sets</span>
        {sets.map((set) => {
          const active = activeSet?.id === set.id;
          const count = set.accountIds.filter((id) => usable.has(id)).length;
          return (
            <button
              key={set.id}
              type="button"
              onClick={(e) => apply(set, e.metaKey || e.ctrlKey || e.shiftKey)}
              title={`${set.name}: ${count} account${count === 1 ? '' : 's'} · ⌘-click to add to your selection`}
              className={cn(
                'group inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-all',
                active
                  ? 'border-transparent font-semibold text-white shadow-sm'
                  : 'border-border text-text-muted hover:border-border-strong hover:text-text',
                count === 0 && 'opacity-50',
              )}
              style={active ? { background: set.color } : undefined}
            >
              {set.emoji ? (
                <span className="text-[13px] leading-none">{set.emoji}</span>
              ) : (
                <span className="size-2 rounded-full" style={{ background: active ? '#fff' : set.color }} />
              )}
              {set.name}
              <span className={cn('tabular-nums', active ? 'text-white/80' : 'text-text-subtle')}>{count}</span>
            </button>
          );
        })}
        {canSaveSelection && (
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-brand/50 px-2.5 py-1 text-[12px] font-medium text-brand hover:bg-brand/10"
          >
            + Save {selected.length} as a set
          </button>
        )}
        {sets.length === 0 && !canSaveSelection && (
          <span className="text-[12px] text-text-muted">Select 2+ accounts to save them as a set you can pick in one click.</span>
        )}
        {sets.length > 0 && (
          <button type="button" onClick={() => setManageOpen(true)} className="ml-auto text-[12px] font-medium text-text-muted hover:text-text hover:underline">
            Manage
          </button>
        )}
      </div>

      <SetEditor
        open={editing !== null}
        set={editing === 'new' ? null : editing}
        initialIds={editing === 'new' ? selected : undefined}
        accounts={accounts}
        clientId={clientId}
        onClose={() => setEditing(null)}
        onSaved={(saved, isNew) => {
          setEditing(null);
          setSets((prev) => (isNew ? [...prev, saved] : prev.map((s) => (s.id === saved.id ? saved : s))));
          toast.success(isNew ? `Saved “${saved.name}”` : 'Set updated');
        }}
        onDeleted={(id) => {
          setEditing(null);
          setSets((prev) => prev.filter((s) => s.id !== id));
        }}
      />

      <Modal
        open={manageOpen}
        onClose={() => setManageOpen(false)}
        title="Social sets"
        description="Groups of accounts you post to together. Drag to reorder."
        footer={
          <>
            <Button variant="ghost" onClick={() => setManageOpen(false)}>
              Done
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setManageOpen(false);
                setEditing('new');
              }}
            >
              New set
            </Button>
          </>
        }
      >
        <ManageList
          sets={sets}
          accounts={accounts}
          onEdit={(s) => {
            setManageOpen(false);
            setEditing(s);
          }}
          onReorder={(next) => {
            setSets(next);
            api.reorderSocialSets(next.map((s) => s.id)).catch(() => toast.error('Could not save the new order.'));
          }}
        />
      </Modal>
    </div>
  );
}

function ManageList({
  sets,
  accounts,
  onEdit,
  onReorder,
}: {
  sets: SocialSet[];
  accounts: SetAccount[];
  onEdit: (s: SocialSet) => void;
  onReorder: (next: SocialSet[]) => void;
}) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return (
    <ul className="flex flex-col gap-2">
      {sets.map((set, i) => (
        <li
          key={set.id}
          draggable
          onDragStart={() => setDragFrom(i)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            if (dragFrom === null || dragFrom === i) return;
            const next = [...sets];
            const [moved] = next.splice(dragFrom, 1);
            next.splice(i, 0, moved);
            setDragFrom(null);
            onReorder(next);
          }}
          className="flex items-center gap-3 rounded-[12px] border border-border bg-surface px-3 py-2.5"
        >
          <span className="cursor-grab text-text-subtle" aria-hidden>
            ⋮⋮
          </span>
          <span className="flex size-8 items-center justify-center rounded-full text-sm text-white" style={{ background: set.color }}>
            {set.emoji || set.name.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-text">{set.name}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-1">
              {set.accountIds.map((id) => {
                const a = byId.get(id);
                return a ? (
                  <span key={id} title={a.accountName} className="inline-flex">
                    <PlatformIcon platform={a.platform} sx={{ fontSize: 14, color: getPlatformColor(a.platform) }} />
                  </span>
                ) : null;
              })}
              <span className="ml-1 text-[11px] text-text-muted">{set.accountIds.length} accounts</span>
            </div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => onEdit(set)}>
            Edit
          </Button>
        </li>
      ))}
    </ul>
  );
}

function SetEditor({
  open,
  set,
  initialIds,
  accounts,
  clientId,
  onClose,
  onSaved,
  onDeleted,
}: {
  open: boolean;
  set: SocialSet | null;
  initialIds?: string[];
  accounts: SetAccount[];
  clientId?: string | null;
  onClose: () => void;
  onSaved: (set: SocialSet, isNew: boolean) => void;
  onDeleted: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[0]);
  const [emoji, setEmoji] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(set?.name || '');
    setColor(set?.color || COLORS[Math.floor(Math.random() * COLORS.length)]);
    setEmoji(set?.emoji || '');
    setIds(set?.accountIds || initialIds || []);
    setConfirmDelete(false);
  }, [open, set, initialIds]);

  const toggle = (id: string) => setIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const save = async () => {
    setSaving(true);
    try {
      const body = { name: name.trim(), color, emoji: emoji.trim() || null, accountIds: ids };
      const res = set ? await api.updateSocialSet(set.id, body) : await api.createSocialSet({ ...body, clientId: clientId || null });
      onSaved(res.data, !set);
    } catch (err) {
      toast.error(errorText(err, 'Could not save the set.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!set) return;
    try {
      await api.deleteSocialSet(set.id);
      onDeleted(set.id);
    } catch (err) {
      toast.error(errorText(err, 'Could not delete the set.'));
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={set ? 'Edit social set' : 'New social set'}
      description="Pick it above the account list to select all of these accounts at once."
      footer={
        <>
          {set &&
            (confirmDelete ? (
              <Button variant="danger" className="mr-auto" onClick={remove}>
                Really delete?
              </Button>
            ) : (
              <Button variant="ghost" className="mr-auto text-danger" onClick={() => setConfirmDelete(true)}>
                Delete set
              </Button>
            ))}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={saving || !name.trim() || ids.length === 0}>
            {saving ? <Spinner /> : null}
            {set ? 'Save' : 'Create set'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-end gap-3">
          <div className="flex-1">
            <Input
              label="Name"
              autoFocus
              placeholder="e.g. Brand – all networks, Short video, Client A"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="w-20">
            <Input label="Emoji" placeholder="🚀" value={emoji} maxLength={4} onChange={(e) => setEmoji(e.target.value)} />
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-text">Colour</p>
          <div className="flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Colour ${c}`}
                onClick={() => setColor(c)}
                className={cn('size-7 rounded-full ring-offset-2 ring-offset-surface', color === c && 'ring-2 ring-text')}
                style={{ background: c }}
              />
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-[13px] font-medium text-text">Accounts · {ids.length} selected</p>
            <button
              type="button"
              className="text-xs font-medium text-brand hover:underline"
              onClick={() => setIds(ids.length === accounts.length ? [] : accounts.map((a) => a.id))}
            >
              {ids.length === accounts.length ? 'Clear' : 'Select all'}
            </button>
          </div>
          <div className="grid max-h-72 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
            {accounts.map((a) => {
              const on = ids.includes(a.id);
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => toggle(a.id)}
                  className={cn(
                    'flex items-center gap-2 rounded-[10px] border px-3 py-2 text-left text-[13px] transition-colors',
                    on ? 'border-brand bg-brand/10 text-text' : 'border-border text-text-muted hover:bg-surface-sunken',
                  )}
                >
                  <PlatformIcon platform={a.platform} sx={{ fontSize: 18, color: getPlatformColor(a.platform), ...(!on && { filter: 'grayscale(1)', opacity: 0.6 }) }} />
                  <span className="flex-1 truncate">{a.accountName}</span>
                  <span className={cn('flex size-4 items-center justify-center rounded border text-[10px]', on ? 'border-brand bg-brand text-white' : 'border-border')}>
                    {on ? '✓' : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </Modal>
  );
}
