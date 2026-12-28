'use client';

import { useEffect, useState } from 'react';
import { Add as AddIcon } from '@/components/icons';
import { Alert, Button, Input, Modal, Select, Switch, cn } from '@/components/ui';
import api from '@/services/api';

export interface TimeSlot {
  id?: string;
  dayOfWeek: number;
  timeOfDay: string;
}

export interface Category {
  id: string;
  name: string;
  description: string | null;
  color: string;
  recycle: boolean;
  hashtagCollectionId: string | null;
  hashtagCollection?: { id: string; name: string; hashtags: string[] } | null;
  slots: TimeSlot[];
  queuedPosts: number;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const COLORS = ['#1976d2', '#2e7d32', '#ed6c02', '#9c27b0', '#d32f2f', '#0288d1', '#5d4037'];

const emptyDraft = {
  name: '',
  description: '',
  color: COLORS[0],
  recycle: false,
  hashtagCollectionId: null as string | null,
  slots: [] as TimeSlot[],
};

type Draft = typeof emptyDraft;

interface CategoryFormDialogProps {
  open: boolean;
  /** Null creates a new category; otherwise the one being edited. */
  editing: Category | null;
  onClose: () => void;
  /** Called with the saved category once the server confirms the write. */
  onSaved: (category: Category) => void;
  /** Starting values for a new category — the product tour's "Quotes" starter, say. */
  initialDraft?: Partial<Draft>;
}

/**
 * The create/edit form for a category, including its posting-time slots.
 *
 * Shared between the Categories page and the post composer, so a queue can be
 * created or fixed up without leaving whichever page needed it.
 */
export function CategoryFormDialog({
  open,
  editing,
  onClose,
  onSaved,
  initialDraft,
}: CategoryFormDialogProps) {
  const [draft, setDraft] = useState(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newSlot, setNewSlot] = useState({ dayOfWeek: 1, timeOfDay: '09:00' });
  const [suggesting, setSuggesting] = useState(false);
  const [suggestionBasis, setSuggestionBasis] = useState<string | null>(null);
  const [hashtagSets, setHashtagSets] = useState<{ id: string; name: string; hashtags: string[] }[]>([]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSuggestionBasis(null);
    setDraft(
      editing
        ? {
            name: editing.name,
            description: editing.description || '',
            color: editing.color,
            recycle: editing.recycle,
            hashtagCollectionId: editing.hashtagCollectionId ?? null,
            slots: editing.slots.map((slot) => ({ dayOfWeek: slot.dayOfWeek, timeOfDay: slot.timeOfDay })),
          }
        : { ...emptyDraft, ...initialDraft },
    );
    api
      .getHashtagSets()
      .then(({ data }) => setHashtagSets(data ?? []))
      // Not worth an error: the picker simply offers nothing, and the rest of the
      // dialog still works.
      .catch(() => setHashtagSets([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);

  const addSlot = () => {
    const exists = draft.slots.some(
      (slot) => slot.dayOfWeek === newSlot.dayOfWeek && slot.timeOfDay === newSlot.timeOfDay,
    );
    if (exists) return;
    setDraft({ ...draft, slots: [...draft.slots, { ...newSlot }] });
  };

  const removeSlot = (index: number) => {
    setDraft({ ...draft, slots: draft.slots.filter((_, i) => i !== index) });
  };

  /**
   * Fill the slots from what has actually worked. Suggestions are added to what is
   * already there rather than replacing it — nobody wants their own times wiped by
   * a button they pressed to see what it did.
   */
  const suggestSlots = async () => {
    setSuggesting(true);
    setError(null);
    try {
      const response = await api.getBestTimes({ limit: 3 });
      const suggested: TimeSlot[] = response.data?.slots || [];

      const merged = [...draft.slots];
      for (const slot of suggested) {
        const already = merged.some(
          (existing) => existing.dayOfWeek === slot.dayOfWeek && existing.timeOfDay === slot.timeOfDay,
        );
        if (!already) merged.push({ dayOfWeek: slot.dayOfWeek, timeOfDay: slot.timeOfDay });
      }

      setDraft({ ...draft, slots: merged });
      setSuggestionBasis(
        response.data?.basis === 'history'
          ? `From your own results across ${response.data?.measuredPosts} measured posts`
          : 'Not enough measured posts yet, so these are the usual good times for your platforms',
      );
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not work out your best times');
    } finally {
      setSuggesting(false);
    }
  };

  const save = async () => {
    if (!draft.name.trim()) {
      setError('Give the category a name');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const response = editing
        ? await api.updateContentCategory(editing.id, draft)
        : await api.createContentCategory(draft);
      onSaved(response.data);
      onClose();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save the category');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={editing ? `Edit ${editing.name}` : 'New category'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={save}>
            {editing ? 'Save changes' : 'Create'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <Alert tone="danger" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        <Input
          label="Name"
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          autoFocus
        />
        <Input
          label="Description"
          value={draft.description}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
        />

        <div>
          <p className="mb-1.5 text-[12px] text-muted">Colour</p>
          <div className="flex gap-2">
            {COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`Use ${color}`}
                onClick={() => setDraft({ ...draft, color })}
                style={{ backgroundColor: color }}
                className={cn(
                  'h-7 w-7 rounded-full transition-[box-shadow]',
                  draft.color === color
                    ? 'ring-2 ring-text ring-offset-2 ring-offset-surface'
                    : 'ring-1 ring-border',
                )}
              />
            ))}
          </div>
        </div>

        <Switch
          checked={draft.recycle}
          onChange={(next) => setDraft({ ...draft, recycle: next })}
          label="Evergreen — publish these again after they have been out"
        />

        {/* Hashtags belong to the kind of post, so they are set here once rather
            than retyped on every post. Applied to imported items too. */}
        <Select
          label="Default hashtags"
          value={draft.hashtagCollectionId ?? ''}
          onChange={(event) =>
            setDraft({ ...draft, hashtagCollectionId: event.target.value || null })
          }
          hint={
            hashtagSets.length
              ? 'Added to posts in this category, including ones imported from a feed. You can still edit them per post.'
              : 'No hashtag sets yet — create one under Sources → Hashtag sets.'
          }
        >
          <option value="">None</option>
          {hashtagSets.map((set) => (
            <option key={set.id} value={set.id}>
              {set.name} ({set.hashtags.length})
            </option>
          ))}
        </Select>

        <div className="border-t border-border pt-4">
          <p className="text-[14px] font-semibold text-text">Posting times</p>
          <p className="mt-0.5 text-[12px] text-muted">
            Each slot publishes whatever is next in this category, in your organization&rsquo;s
            timezone.
          </p>

          <div className="mt-3 flex flex-wrap items-end gap-2">
            <Select
              label="Day"
              value={String(newSlot.dayOfWeek)}
              onChange={(event) => setNewSlot({ ...newSlot, dayOfWeek: Number(event.target.value) })}
              fieldClassName="min-w-[120px]"
            >
              {DAYS.map((day, index) => (
                <option key={day} value={index}>
                  {day}
                </option>
              ))}
            </Select>
            <Input
              label="Time"
              type="time"
              value={newSlot.timeOfDay}
              onChange={(event) => setNewSlot({ ...newSlot, timeOfDay: event.target.value })}
            />
            <Button icon={<AddIcon />} onClick={addSlot}>
              Add
            </Button>
            <Button loading={suggesting} onClick={suggestSlots}>
              Suggest
            </Button>
          </div>

          {suggestionBasis && (
            <Alert tone="info" className="mt-3" onClose={() => setSuggestionBasis(null)}>
              {suggestionBasis}
            </Alert>
          )}

          {draft.slots.length === 0 ? (
            <Alert tone="info" className="mt-3">
              With no times, this category holds posts but never publishes them.
            </Alert>
          ) : (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {draft.slots
                .slice()
                .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.timeOfDay.localeCompare(b.timeOfDay))
                .map((slot, index) => (
                  <span
                    key={`${slot.dayOfWeek}-${slot.timeOfDay}`}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[12px] text-text"
                  >
                    {DAYS[slot.dayOfWeek]} {slot.timeOfDay}
                    <button
                      type="button"
                      aria-label="Remove this slot"
                      onClick={() => removeSlot(index)}
                      className="text-subtle transition-colors hover:text-danger"
                    >
                      ×
                    </button>
                  </span>
                ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
