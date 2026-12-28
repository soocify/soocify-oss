'use client';

import React, { useEffect, useState } from 'react';
import api from '@/services/api';
import { Alert, Badge, Button, Input, Loading, Modal, Textarea } from '@/components/ui';
import { PlatformIcon } from '@/config/platforms';

interface EditOption {
  postPlatformId: string;
  platform: string;
  platformName: string;
  accountName: string;
  url: string | null;
  text: string;
  title: string;
  link: string;
  maxText: number | null;
  editable: boolean;
  fields: Array<'text' | 'title' | 'link'>;
  reason?: string;
  editableUntil?: string;
  lastEditedAt: string | null;
}

interface Draft {
  text: string;
  title: string;
  link: string;
}

type RowState = { saving?: boolean; saved?: boolean; error?: string | null };

const errorOf = (error: any) => error?.response?.data?.message || error?.message || 'Could not save the change.';

/** Minutes left of X's edit window, for the countdown. */
function minutesLeft(until?: string) {
  if (!until) return null;
  return Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 60000));
}

/**
 * Edit a post after it has gone out, one platform at a time. Each platform's
 * API allows different things, so each copy has its own fields and its own Save,
 * and the ones that can't be edited say why and link to the post.
 */
export function EditPublishedModal({
  open,
  postId,
  onClose,
  onSaved,
}: {
  open: boolean;
  postId: string | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [options, setOptions] = useState<EditOption[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [everywhere, setEverywhere] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !postId) return;
    setOptions(null);
    setRows({});
    setLoadError(null);
    setEverywhere('');
    api
      .getPublishedEditOptions(postId)
      .then((response) => {
        const list = response.data as EditOption[];
        setOptions(list);
        setDrafts(Object.fromEntries(list.map((o) => [o.postPlatformId, { text: o.text, title: o.title, link: o.link }])));
      })
      .catch((error) => setLoadError(errorOf(error)));
  }, [open, postId]);

  const editable = options?.filter((o) => o.editable) ?? [];
  const locked = options?.filter((o) => !o.editable) ?? [];

  const setDraft = (id: string, patch: Partial<Draft>) => {
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
    setRows((current) => ({ ...current, [id]: { ...current[id], saved: false, error: null } }));
  };

  const changed = (option: EditOption) => {
    const draft = drafts[option.postPlatformId];
    if (!draft) return {};
    const change: Record<string, string> = {};
    if (option.fields.includes('text') && draft.text !== option.text) change.text = draft.text;
    if (option.fields.includes('title') && draft.title !== option.title) change.title = draft.title;
    if (option.fields.includes('link') && draft.link !== option.link) change.link = draft.link;
    return change;
  };

  const save = async (option: EditOption) => {
    const change = changed(option);
    if (!Object.keys(change).length || !postId) return;
    setRows((current) => ({ ...current, [option.postPlatformId]: { saving: true } }));
    try {
      await api.editPublishedPost(postId, option.postPlatformId, change);
      setOptions((current) =>
        current?.map((o) => (o.postPlatformId === option.postPlatformId ? { ...o, ...change, lastEditedAt: new Date().toISOString() } : o)) ?? null,
      );
      setRows((current) => ({ ...current, [option.postPlatformId]: { saved: true } }));
      onSaved?.();
    } catch (error) {
      setRows((current) => ({ ...current, [option.postPlatformId]: { error: errorOf(error) } }));
    }
  };

  const saveAll = async () => {
    for (const option of editable) {
      if (Object.keys(changed(option)).length) await save(option);
    }
  };

  const pending = editable.filter((o) => Object.keys(changed(o)).length > 0).length;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Edit live post"
      description="Changes go out on each platform as soon as you save. Photos and videos can't be swapped after posting."
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          {editable.length > 1 && (
            <Button variant="primary" onClick={saveAll} disabled={!pending}>
              Save {pending ? `${pending} change${pending === 1 ? '' : 's'}` : 'changes'}
            </Button>
          )}
        </>
      }
    >
      {loadError ? (
        <Alert tone="danger">{loadError}</Alert>
      ) : !options ? (
        <Loading label="Checking what each platform allows…" />
      ) : (
        <div className="grid gap-5">
          {editable.length > 1 && (
            <div className="rounded-xl border border-border bg-surface-muted p-4">
              <Textarea
                label="Same text everywhere (optional)"
                rows={3}
                value={everywhere}
                placeholder="Type here to fill every platform below, then adjust any of them."
                onChange={(event) => {
                  const text = event.target.value;
                  setEverywhere(text);
                  for (const option of editable) {
                    if (option.fields.includes('text')) setDraft(option.postPlatformId, { text });
                  }
                }}
              />
            </div>
          )}

          {editable.length === 0 && (
            <Alert tone="info">None of this post&apos;s platforms allow editing through Soocify any more. Open each one below to edit it there.</Alert>
          )}

          {editable.map((option) => {
            const draft = drafts[option.postPlatformId] || { text: '', title: '', link: '' };
            const state = rows[option.postPlatformId] || {};
            const left = minutesLeft(option.editableUntil);
            const over = option.maxText !== null && draft.text.length > option.maxText;
            return (
              <div key={option.postPlatformId} className="rounded-xl border border-border p-4">
                <div className="mb-3 flex items-center gap-2">
                  <PlatformIcon platform={option.platform} fontSize="small" />
                  <span className="font-medium text-text">{option.platformName}</span>
                  <span className="truncate text-sm text-text-muted">{option.accountName}</span>
                  {left !== null && <Badge tone="warning">{left} min left to edit</Badge>}
                  {state.saved && <Badge tone="success">Saved</Badge>}
                  {option.url && (
                    <a href={option.url} target="_blank" rel="noopener noreferrer" className="ml-auto text-sm text-accent hover:underline">
                      Open post
                    </a>
                  )}
                </div>
                <div className="grid gap-3">
                  {option.fields.includes('title') && (
                    <Input label="Title" value={draft.title} onChange={(e) => setDraft(option.postPlatformId, { title: e.target.value })} />
                  )}
                  {option.fields.includes('text') && (
                    <Textarea
                      label={option.platform === 'youtube' ? 'Description' : option.platform === 'pinterest' ? 'Description' : 'Caption'}
                      rows={5}
                      value={draft.text}
                      onChange={(e) => setDraft(option.postPlatformId, { text: e.target.value })}
                    />
                  )}
                  {option.fields.includes('link') && (
                    <Input label="Link" placeholder="https://" value={draft.link} onChange={(e) => setDraft(option.postPlatformId, { link: e.target.value })} />
                  )}
                  <div className="flex items-center gap-3">
                    {option.maxText !== null && (
                      <span className={over ? 'text-xs text-danger' : 'text-xs text-text-subtle'}>
                        {draft.text.length} / {option.maxText}
                      </span>
                    )}
                    {state.error && <span className="text-xs text-danger">{state.error}</span>}
                    <Button
                      size="sm"
                      variant="primary"
                      className="ml-auto"
                      loading={state.saving}
                      disabled={!Object.keys(changed(option)).length || over}
                      onClick={() => save(option)}
                    >
                      Save on {option.platformName}
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}

          {locked.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-text">Edit these in their own apps</h3>
              <ul className="divide-y divide-border rounded-xl border border-border">
                {locked.map((option) => (
                  <li key={option.postPlatformId} className="flex items-start gap-3 p-3">
                    <PlatformIcon platform={option.platform} fontSize="small" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-text">
                        {option.platformName} <span className="font-normal text-text-muted">· {option.accountName}</span>
                      </div>
                      <div className="text-xs text-text-muted">{option.reason}</div>
                    </div>
                    {option.url && (
                      <a href={option.url} target="_blank" rel="noopener noreferrer" className="shrink-0 text-sm text-accent hover:underline">
                        Open
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
