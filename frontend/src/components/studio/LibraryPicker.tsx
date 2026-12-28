'use client';

import React, { useRef, useState } from 'react';
import { Button, EmptyState, Input, Modal, Skeleton, Spinner, cn } from '@/components/ui';
import { LibraryAsset, assetKind, displayName, errorText, saveToLibrary, useLibrary } from './shared';

/**
 * Choose a file from the media library, or upload a new one into it.
 * Used by every Media Studio tool so a file is only ever uploaded once.
 */
export function LibraryPicker({
  open,
  onClose,
  onPick,
  kind,
  title,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (asset: { url: string; name: string; mimeType: string | null }) => void;
  kind: 'image' | 'video';
  title?: string;
}) {
  const [q, setQ] = useState('');
  const { assets, loading, error, reload } = useLibrary({ kind, q: q || undefined });
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      const url = await saveToLibrary(file, file.name);
      onPick({ url, name: file.name, mimeType: file.type || null });
      onClose();
      reload();
    } catch (err) {
      setUploadError(errorText(err, 'Upload failed.'));
    } finally {
      setUploading(false);
    }
  };

  const items = assets.filter((a) => {
    const k = assetKind(a);
    return kind === 'image' ? k === 'image' || k === 'gif' : k === 'video';
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={title || (kind === 'image' ? 'Choose an image' : 'Choose a video')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => fileRef.current?.click()} disabled={uploading}>
            {uploading ? <Spinner /> : null}
            Upload from computer
          </Button>
        </>
      }
    >
      <input
        ref={fileRef}
        type="file"
        hidden
        accept={kind === 'image' ? 'image/*' : 'video/*'}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) upload(file);
          e.target.value = '';
        }}
      />
      <Input placeholder="Search by name, collection or tag" value={q} onChange={(e) => setQ(e.target.value)} />
      {(error || uploadError) && <p className="mt-3 text-sm text-danger">{uploadError || error}</p>}
      <div
        className="mt-4 max-h-[55vh] overflow-y-auto"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files?.[0];
          if (file) upload(file);
        }}
      >
        {loading ? (
          <div role="status" aria-label="Loading media" className="grid grid-cols-3 gap-3 sm:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="aspect-square w-full" rounded="lg" />
            ))}
            <span className="sr-only">Loading media…</span>
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title={`No ${kind === 'image' ? 'images' : 'videos'} yet`}
            description="Upload one, or drop a file here."
          />
        ) : (
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
            {items.map((asset: LibraryAsset) => (
              <button
                key={asset.id}
                type="button"
                onClick={() => {
                  onPick({ url: asset.url, name: displayName(asset), mimeType: asset.mimeType });
                  onClose();
                }}
                className={cn(
                  'group overflow-hidden rounded-[10px] border border-border bg-surface-muted text-left',
                  'hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                )}
              >
                <div className="aspect-square w-full overflow-hidden bg-black/5">
                  {kind === 'image' ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={asset.url} alt="" className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <video src={asset.url} className="h-full w-full object-cover" muted preload="metadata" />
                  )}
                </div>
                <p className="truncate px-2 py-1.5 text-xs text-muted group-hover:text-text">{displayName(asset)}</p>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
