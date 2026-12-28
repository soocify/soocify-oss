'use client';

import React, { useEffect, useState } from 'react';
import { Button, Input } from '@/components/ui';
import api from '@/services/api';

const MIN_TAGS = 3;
const bare = (tag: string) => tag.replace(/^#+/, '').toLowerCase();

/**
 * Keep the tags in a post as a hashtag set without leaving the composer.
 * Appears once there are at least 3 tags; a name + Enter saves them as a new set.
 * Shown only to roles that may create sets (`canCreate`).
 */
export default function HashtagSetSaver({
  tags,
  sets,
  clientId,
  canCreate,
  onSaved,
}: {
  tags: string[];
  /** Existing sets: the box stays away while every tag in the field comes from them. */
  sets: { hashtags: string[] }[];
  clientId?: string;
  canCreate: boolean;
  onSaved: () => void | Promise<void>;
}) {
  const [name, setName] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const unique = Array.from(new Set(tags.map(bare).filter(Boolean)));
  const showCreate = canCreate;
  // Tags that come from sets fully present in the field are already saved; only something
  // typed by hand (or left over from a partly-present set) is worth offering to save.
  const covered = new Set(
    sets
      .map((set) => set.hashtags.map(bare))
      .filter((setTags) => setTags.length > 0 && setTags.every((tag) => unique.includes(tag)))
      .flat(),
  );
  const alreadySaved = unique.every((tag) => covered.has(tag));
  const tagKey = unique.slice().sort().join(',');

  // A confirmation belongs to the tags it was shown for; change them and it goes.
  useEffect(() => {
    setMsg(null);
  }, [tagKey]);

  if (!showCreate || unique.length < MIN_TAGS) return null;
  // Saved as-is: no box, only the confirmation until something changes.
  if (alreadySaved)
    return msg ? (
      <p role="status" className="mb-3 text-xs text-text-muted">
        {msg.text}
      </p>
    ) : null;

  const run = async (job: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await job();
      setOpen(false);
      await onSaved();
      setMsg({ ok: true, text: done });
    } catch (err: any) {
      setMsg({ ok: false, text: err.response?.data?.message || 'Could not save the hashtags' });
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    name.trim() &&
    run(async () => {
      await api.createHashtagSet({ name: name.trim(), hashtags: unique, ...(clientId ? { clientId } : {}) });
      setName('');
    }, `Saved as "${name.trim()}"`);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="rounded-full border border-border px-3 py-1 text-[13px] text-text hover:bg-surface-sunken"
      >
        Use these tags often?
      </button>
      {open && (
        <>
          <Input
            fieldClassName="w-64"
            placeholder="Name it, e.g. Product launches"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                create();
              }
            }}
            aria-label="Name for these hashtags, to reuse them later"
          />
          <Button onClick={create} disabled={!name.trim() || busy} loading={busy}>
            Save for reuse
          </Button>
        </>
      )}
      {msg && (
        <span role="status" className={`text-xs ${msg.ok ? 'text-text-muted' : 'text-danger'}`}>
          {msg.text}
        </span>
      )}
    </div>
  );
}
