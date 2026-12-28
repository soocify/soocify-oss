'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import api from '@/services/api';
import toast from '@/utils/toast';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Input,
  Modal,
  SegmentedControl,
  Skeleton,
  Spinner,
  cn,
} from '@/components/ui';
import {
  LibraryAsset,
  assetKind,
  displayName,
  errorText,
  fontFamilyFor,
  formatBytes,
  removeBackground,
  safeObjectUrl,
  saveToLibrary,
  useLibrary,
} from './shared';

type KindFilter = 'all' | 'image' | 'video' | 'font' | 'audio';
const ALL = '__all__';
const UNSORTED = '__none__';

export function LibraryTab({
  onOpenInEditor,
  onEditTranscript,
}: {
  onOpenInEditor: (url: string) => void;
  onEditTranscript: (url: string) => void;
}) {
  const [collection, setCollection] = useState<string>(ALL);
  const [tag, setTag] = useState<string | null>(null);
  const [kind, setKind] = useState<KindFilter>('all');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openAsset, setOpenAsset] = useState<LibraryAsset | null>(null);
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [newCollectionOpen, setNewCollectionOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<LibraryAsset[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const filter = useMemo(
    () => ({
      collection: collection === ALL ? undefined : collection,
      tag: tag || undefined,
      q: q.trim() || undefined,
      kind: kind === 'all' ? undefined : kind,
    }),
    [collection, tag, q, kind],
  );
  const { assets, summary, loading, error, reload } = useLibrary(filter);

  useEffect(() => setSelected(new Set()), [collection, tag, kind, q]);

  const currentCollection = collection !== ALL && collection !== UNSORTED ? collection : null;

  const uploadFiles = async (files: File[]) => {
    if (!files.length) return;
    setUploading({ done: 0, total: files.length });
    let failed = 0;
    for (const [i, file] of files.entries()) {
      try {
        await saveToLibrary(file, file.name, currentCollection);
      } catch {
        failed += 1;
      }
      setUploading({ done: i + 1, total: files.length });
    }
    setUploading(null);
    if (failed) toast.error(`${failed} of ${files.length} files failed to upload.`);
    reload();
  };

  const selectedAssets = assets.filter((a) => selected.has(a.id));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const patch = async (ids: string[], body: { collection?: string | null; addTags?: string[]; tags?: string[]; name?: string }) => {
    try {
      await api.updateLibraryAssets({ ids, ...body });
      reload();
      return true;
    } catch (err) {
      toast.error(errorText(err, 'Could not update the files.'));
      return false;
    }
  };

  const deleteAssets = async (list: LibraryAsset[]) => {
    let failed = 0;
    for (const asset of list) {
      try {
        await api.deleteLibraryFile(asset.url);
      } catch {
        failed += 1;
      }
    }
    if (failed) toast.error(`${failed} files could not be deleted.`);
    setSelected(new Set());
    setOpenAsset(null);
    reload();
  };

  const kindOptions: { value: KindFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'image', label: 'Images' },
    { value: 'video', label: 'Videos' },
    { value: 'font', label: 'Fonts' },
    { value: 'audio', label: 'Audio' },
  ];

  return (
    <div className="flex flex-col gap-5 lg:flex-row">
      {/* Collections & tags */}
      <aside className="w-full shrink-0 lg:w-56">
        <div className="rounded-[14px] border border-border bg-surface p-2">
          <SidebarRow active={collection === ALL} onClick={() => setCollection(ALL)} label="All files" count={summary?.total} />
          <SidebarRow
            active={collection === UNSORTED}
            onClick={() => setCollection(UNSORTED)}
            label="Unsorted"
            count={summary?.unsorted}
          />
          <div className="mt-3 flex items-center justify-between px-2 pb-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-subtle">Collections</span>
            <button
              type="button"
              className="text-xs font-medium text-accent hover:underline"
              onClick={() => setNewCollectionOpen(true)}
            >
              + New
            </button>
          </div>
          {summary?.collections.length ? (
            summary.collections.map((c) => (
              <SidebarRow
                key={c.name}
                active={collection === c.name}
                onClick={() => setCollection(c.name)}
                label={c.name}
                count={c.count}
                icon="▣"
                onDropFiles={(ids) => patch(ids, { collection: c.name })}
              />
            ))
          ) : (
            <p className="px-2 py-1 text-xs text-muted">Group files into collections like “Brand” or “Launch”.</p>
          )}
          {!!summary?.tags.length && (
            <>
              <div className="mt-3 px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-subtle">Tags</div>
              <div className="flex flex-wrap gap-1.5 px-2 pb-2">
                {summary.tags.slice(0, 30).map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => setTag(tag === t.name ? null : t.name)}
                    className={cn(
                      'rounded-full border px-2 py-0.5 text-xs',
                      tag === t.name
                        ? 'border-accent bg-accent text-accent-text'
                        : 'border-border text-muted hover:border-border-strong hover:text-text',
                    )}
                  >
                    #{t.name} <span className="opacity-60">{t.count}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        {currentCollection && (
          <CollectionActions name={currentCollection} onChanged={(to) => { setCollection(to ?? ALL); reload(); }} />
        )}
      </aside>

      {/* Files */}
      <section className="min-w-0 flex-1">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="min-w-[200px] flex-1">
            <Input placeholder="Search files, collections, tags…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <SegmentedControl value={kind} onChange={setKind} options={kindOptions} size="sm" />
          <Button variant="primary" onClick={() => fileRef.current?.click()} disabled={!!uploading}>
            {uploading ? <Spinner /> : <span aria-hidden>↑</span>}
            {uploading ? `Uploading ${uploading.done}/${uploading.total}` : 'Upload'}
          </Button>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept="image/*,video/*,audio/*,.ttf,.otf,.woff,.woff2"
            onChange={(e) => {
              uploadFiles(Array.from(e.target.files || []));
              e.target.value = '';
            }}
          />
        </div>

        {tag && (
          <div className="mb-3 flex items-center gap-2 text-sm text-muted">
            Tagged <Badge tone="info">#{tag}</Badge>
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => setTag(null)}>
              Clear
            </button>
          </div>
        )}

        {selected.size > 0 && (
          <div className="sticky top-2 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-[12px] border border-border bg-surface px-3 py-2 shadow-sm">
            <span className="text-sm font-medium text-text">{selected.size} selected</span>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setMoveOpen(true)}>
                Move to collection
              </Button>
              <Button size="sm" onClick={() => setTagOpen(true)}>
                Add tags
              </Button>
              <Button size="sm" variant="danger" onClick={() => setConfirmDelete(selectedAssets)}>
                Delete
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </div>
          </div>
        )}

        <div
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            setDragOver(false);
            if (e.dataTransfer.files?.length) {
              e.preventDefault();
              uploadFiles(Array.from(e.dataTransfer.files));
            }
          }}
          className={cn(
            'min-h-[320px] rounded-[14px] border border-dashed p-3 transition-colors',
            dragOver ? 'border-accent bg-accent/5' : 'border-transparent',
          )}
        >
          {error && <p className="mb-3 text-sm text-danger">{error}</p>}
          {loading && !assets.length ? (
            <div role="status" aria-label="Loading library" className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {Array.from({ length: 10 }).map((_, i) => (
                <div key={i} className="space-y-2 rounded-xl border border-border bg-surface p-2">
                  <Skeleton className="aspect-square w-full" rounded="lg" />
                  <Skeleton className="h-3 w-3/4" />
                </div>
              ))}
              <span className="sr-only">Loading library…</span>
            </div>
          ) : assets.length === 0 ? (
            <EmptyState
              icon={<span className="text-3xl">🗂️</span>}
              title="Nothing here yet"
              description={
                currentCollection
                  ? `Drop files here to add them to “${currentCollection}”.`
                  : 'Drop images, videos, audio or font files here, or click Upload.'
              }
              action={
                <Button variant="primary" onClick={() => fileRef.current?.click()}>
                  Upload files
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
              {assets.map((asset) => (
                <AssetTile
                  key={asset.id}
                  asset={asset}
                  selected={selected.has(asset.id)}
                  selectedIds={selected}
                  onToggle={() => toggle(asset.id)}
                  onOpen={() => setOpenAsset(asset)}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      <AssetDetails
        asset={openAsset}
        collections={summary?.collections.map((c) => c.name) || []}
        onClose={() => setOpenAsset(null)}
        onSave={async (body) => {
          if (!openAsset) return;
          if (await patch([openAsset.id], body)) {
            toast.success('Saved');
            setOpenAsset(null);
          }
        }}
        onDelete={() => openAsset && setConfirmDelete([openAsset])}
        onOpenInEditor={(url) => {
          setOpenAsset(null);
          onOpenInEditor(url);
        }}
        onEditTranscript={(url) => {
          setOpenAsset(null);
          onEditTranscript(url);
        }}
        onCreated={reload}
      />

      <PromptModal
        open={moveOpen}
        title={`Move ${selected.size} files`}
        label="Collection"
        placeholder="e.g. Brand, Q1 launch"
        suggestions={summary?.collections.map((c) => c.name) || []}
        confirm="Move"
        secondary={{ label: 'Remove from collection', onClick: async () => { await patch(Array.from(selected), { collection: null }); setMoveOpen(false); setSelected(new Set()); } }}
        onClose={() => setMoveOpen(false)}
        onConfirm={async (value) => {
          if (await patch(Array.from(selected), { collection: value })) {
            setMoveOpen(false);
            setSelected(new Set());
          }
        }}
      />
      <PromptModal
        open={tagOpen}
        title={`Tag ${selected.size} files`}
        label="Tags"
        hint="Separate tags with commas."
        placeholder="product, summer, logo"
        suggestions={[]}
        confirm="Add tags"
        onClose={() => setTagOpen(false)}
        onConfirm={async (value) => {
          const tags = value.split(',').map((t) => t.trim()).filter(Boolean);
          if (tags.length && (await patch(Array.from(selected), { addTags: tags }))) {
            setTagOpen(false);
            setSelected(new Set());
          }
        }}
      />
      <PromptModal
        open={newCollectionOpen}
        title="New collection"
        label="Name"
        hint={selected.size ? `The ${selected.size} selected files will be moved into it.` : 'Files you upload while it is open go into it.'}
        placeholder="e.g. Brand assets"
        suggestions={[]}
        confirm="Create"
        onClose={() => setNewCollectionOpen(false)}
        onConfirm={async (value) => {
          if (selected.size) await patch(Array.from(selected), { collection: value });
          setNewCollectionOpen(false);
          setSelected(new Set());
          setCollection(value);
        }}
      />
      <Modal
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        size="sm"
        title={`Delete ${confirmDelete?.length === 1 ? 'this file' : `${confirmDelete?.length} files`}?`}
        description="Posts already published keep their copy on each network, but drafts and scheduled posts that use these files will lose them."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                const list = confirmDelete || [];
                setConfirmDelete(null);
                await deleteAssets(list);
              }}
            >
              Delete
            </Button>
          </>
        }
      />
    </div>
  );
}

function SidebarRow({
  active,
  onClick,
  label,
  count,
  icon,
  onDropFiles,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count?: number;
  icon?: string;
  onDropFiles?: (ids: string[]) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <button
      type="button"
      onClick={onClick}
      onDragOver={(e) => {
        if (onDropFiles && e.dataTransfer.types.includes('application/x-soocify-assets')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData('application/x-soocify-assets');
        if (raw && onDropFiles) {
          e.preventDefault();
          onDropFiles(JSON.parse(raw));
        }
      }}
      className={cn(
        'flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-sm',
        active ? 'bg-surface-muted font-medium text-text' : 'text-muted hover:bg-surface-muted hover:text-text',
        over && 'ring-2 ring-accent',
      )}
    >
      {icon && <span className="text-xs opacity-60">{icon}</span>}
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && <span className="text-xs text-subtle">{count}</span>}
    </button>
  );
}

function AssetTile({
  asset,
  selected,
  selectedIds,
  onToggle,
  onOpen,
}: {
  asset: LibraryAsset;
  selected: boolean;
  selectedIds: Set<string>;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const kind = assetKind(asset);
  return (
    <div
      draggable
      onDragStart={(e) => {
        const ids = selected ? Array.from(selectedIds) : [asset.id];
        e.dataTransfer.setData('application/x-soocify-assets', JSON.stringify(ids));
        e.dataTransfer.effectAllowed = 'move';
      }}
      className={cn(
        'group relative overflow-hidden rounded-[12px] border bg-surface transition-shadow',
        selected ? 'border-accent ring-2 ring-accent' : 'border-border hover:shadow-md',
      )}
    >
      <button type="button" onClick={onOpen} className="block w-full text-left">
        <div className="relative aspect-square w-full overflow-hidden bg-surface-muted">
          <AssetPreview asset={asset} />
          <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">
            {kind}
          </span>
        </div>
        <div className="px-2.5 py-2">
          <p className="truncate text-[13px] font-medium text-text">{displayName(asset)}</p>
          <p className="truncate text-[11px] text-subtle">
            {formatBytes(asset.sizeBytes)}
            {asset.collection ? ` · ${asset.collection}` : ''}
          </p>
          {asset.tags?.length > 0 && (
            <p className="mt-0.5 truncate text-[11px] text-muted">{asset.tags.map((t) => `#${t}`).join(' ')}</p>
          )}
        </div>
      </button>
      <div
        className={cn(
          'absolute left-2 top-2 rounded bg-surface/90 p-0.5 transition-opacity',
          selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
        )}
      >
        <Checkbox checked={selected} onChange={onToggle} />
      </div>
    </div>
  );
}

function AssetPreview({ asset, large }: { asset: LibraryAsset; large?: boolean }) {
  const kind = assetKind(asset);
  const [family, setFamily] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== 'font') return;
    const name = fontFamilyFor(asset);
    let cancelled = false;
    safeObjectUrl(asset.url)
      .then((src) => new FontFace(name, `url(${src})`).load())
      .then((face) => {
        document.fonts.add(face);
        if (!cancelled) setFamily(name);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [asset, kind]);

  if (kind === 'image' || kind === 'gif') {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={asset.url} alt="" loading="lazy" className={cn('h-full w-full', large ? 'object-contain' : 'object-cover')} />;
  }
  if (kind === 'video') {
    return (
      <video
        src={asset.url}
        className={cn('h-full w-full', large ? 'object-contain' : 'object-cover')}
        muted
        preload="metadata"
        controls={large}
        onMouseEnter={(e) => !large && e.currentTarget.play().catch(() => undefined)}
        onMouseLeave={(e) => {
          if (!large) {
            e.currentTarget.pause();
            e.currentTarget.currentTime = 0;
          }
        }}
      />
    );
  }
  if (kind === 'font') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-3 text-center text-text" style={{ fontFamily: family || undefined }}>
        <span className={large ? 'text-6xl' : 'text-4xl'}>Aa</span>
        {large && <span className="text-xl">The quick brown fox jumps over the lazy dog</span>}
        {large && <span className="text-sm text-muted">ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789</span>}
      </div>
    );
  }
  if (kind === 'audio') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-3">
        <span className="text-4xl">♪</span>
        {large && <audio src={asset.url} controls className="w-full" />}
      </div>
    );
  }
  return <div className="flex h-full w-full items-center justify-center text-3xl text-subtle">📄</div>;
}

function AssetDetails({
  asset,
  collections,
  onClose,
  onSave,
  onDelete,
  onOpenInEditor,
  onEditTranscript,
  onCreated,
}: {
  asset: LibraryAsset | null;
  collections: string[];
  onClose: () => void;
  onSave: (body: { name: string; collection: string | null; tags: string[] }) => void;
  onDelete: () => void;
  onOpenInEditor: (url: string) => void;
  onEditTranscript: (url: string) => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [collection, setCollection] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [bgStatus, setBgStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!asset) return;
    setName(displayName(asset));
    setCollection(asset.collection || '');
    setTags(asset.tags || []);
    setTagDraft('');
    setBgStatus(null);
  }, [asset]);

  if (!asset) return null;
  const kind = assetKind(asset);

  const addTag = () => {
    const parts = tagDraft.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (parts.length) setTags((prev) => Array.from(new Set([...prev, ...parts])));
    setTagDraft('');
  };

  const runRemoveBg = async () => {
    try {
      await removeBackground(asset.url, setBgStatus);
      setBgStatus(null);
      toast.success('Background removed. The cut-out was saved to your library.');
      onCreated();
    } catch (err) {
      setBgStatus(null);
      toast.error(errorText(err, 'Background removal failed.'));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={displayName(asset)}
      description={`${kind.toUpperCase()} · ${formatBytes(asset.sizeBytes)} · added ${new Date(asset.createdAt).toLocaleDateString()}`}
      footer={
        <>
          <Button variant="danger" onClick={onDelete} className="mr-auto">
            Delete
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => onSave({ name, collection: collection.trim() || null, tags })}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-[1.3fr_1fr]">
        <div className="flex aspect-square items-center justify-center overflow-hidden rounded-[12px] border border-border bg-[repeating-conic-gradient(#8881_0_25%,transparent_0_50%)] bg-[length:20px_20px]">
          <AssetPreview asset={asset} large />
        </div>
        <div className="flex flex-col gap-4">
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <div>
            <Input
              label="Collection"
              value={collection}
              list="studio-collections"
              placeholder="Unsorted"
              onChange={(e) => setCollection(e.target.value)}
            />
            <datalist id="studio-collections">
              {collections.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-text">Tags</p>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <span key={t} className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-xs text-text">
                  #{t}
                  <button type="button" aria-label={`Remove ${t}`} className="text-muted hover:text-danger" onClick={() => setTags(tags.filter((x) => x !== t))}>
                    ×
                  </button>
                </span>
              ))}
            </div>
            <input
              className="mt-2 h-8 w-full rounded-[8px] border border-border bg-surface px-2.5 text-sm text-text outline-none focus:border-accent"
              placeholder="Add a tag and press Enter"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  addTag();
                }
              }}
              onBlur={addTag}
            />
          </div>
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            {kind === 'image' && (
              <>
                <Button onClick={() => onOpenInEditor(asset.url)}>Open in image editor</Button>
                <Button onClick={runRemoveBg} disabled={!!bgStatus}>
                  {bgStatus ? <Spinner /> : null}
                  {bgStatus || 'Remove background'}
                </Button>
              </>
            )}
            {kind === 'video' && <Button onClick={() => onEditTranscript(asset.url)}>Edit by transcript</Button>}
            <Button
              variant="ghost"
              onClick={() => {
                navigator.clipboard.writeText(asset.url);
                toast.success('Link copied');
              }}
            >
              Copy link
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function CollectionActions({ name, onChanged }: { name: string; onChanged: (to: string | null) => void }) {
  const [renameOpen, setRenameOpen] = useState(false);
  return (
    <div className="mt-2 flex gap-2 px-1">
      <Button size="sm" variant="ghost" onClick={() => setRenameOpen(true)}>
        Rename
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={async () => {
          try {
            await api.renameLibraryCollection(name, null);
            onChanged(null);
          } catch (err) {
            toast.error(errorText(err, 'Could not remove the collection.'));
          }
        }}
      >
        Ungroup
      </Button>
      <PromptModal
        open={renameOpen}
        title={`Rename “${name}”`}
        label="New name"
        initial={name}
        suggestions={[]}
        confirm="Rename"
        onClose={() => setRenameOpen(false)}
        onConfirm={async (value) => {
          try {
            await api.renameLibraryCollection(name, value);
            setRenameOpen(false);
            onChanged(value);
          } catch (err) {
            toast.error(errorText(err, 'Could not rename the collection.'));
          }
        }}
      />
    </div>
  );
}

function PromptModal({
  open,
  title,
  label,
  hint,
  placeholder,
  initial = '',
  suggestions,
  confirm,
  secondary,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  label: string;
  hint?: string;
  placeholder?: string;
  initial?: string;
  suggestions: string[];
  confirm: string;
  secondary?: { label: string; onClick: () => void };
  onClose: () => void;
  onConfirm: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    if (open) setValue(initial);
  }, [open, initial]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={title}
      footer={
        <>
          {secondary && (
            <Button variant="ghost" className="mr-auto" onClick={secondary.onClick}>
              {secondary.label}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!value.trim()} onClick={() => onConfirm(value.trim())}>
            {confirm}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onConfirm(value.trim());
        }}
      >
        <Input label={label} hint={hint} placeholder={placeholder} value={value} autoFocus onChange={(e) => setValue(e.target.value)} />
      </form>
      {suggestions.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setValue(s)}
              className="rounded-full border border-border px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text"
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
