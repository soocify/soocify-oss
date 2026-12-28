'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, EmptyState, Input, Modal, Select, Skeleton, Spinner, Tabs } from '@/components/ui';
import {
  PlayArrow as PlayIcon,
  Search as SearchIcon,
} from '@/components/icons';
import api from '@/services/api';

const UNASSIGNED_CLIENT_FILTER = '__unassigned__';

interface StockAsset {
  provider: 'unsplash' | 'giphy';
  id: string;
  thumbnailUrl: string;
  fullUrl: string;
  description?: string;
  author?: { name: string; url?: string };
  downloadTrackingUrl?: string;
}

interface Provider {
  provider: 'unsplash' | 'giphy';
  configured: boolean;
  label: string;
}

export interface UploadedVideoAsset {
  id: string;
  url: string;
  thumbnailUrl?: string;
  title: string;
  contentType: string;
  postId: string;
  clientId: string | null;
  clientName?: string | null;
  createdAt: string;
}

export interface PickedUploadedVideo {
  url: string;
  thumbnailUrl?: string;
  title?: string;
  clientId?: string | null;
}

type PickerTab = 'unsplash' | 'giphy' | 'uploads';

/**
 * Search Unsplash / GIPHY or reuse previously uploaded videos without leaving the composer.
 *
 * - Stock assets are copied into the organization's own storage before attachment so
 *   platforms never depend on third-party URLs at publish time.
 * - Uploaded videos are already hosted in our storage and scoped to the company, or
 *   filtered per client for agencies.
 */
export default function StockMediaPicker({
  open,
  onClose,
  onPicked,
  onPickedVideo,
  defaultTab,
  allowImages = true,
  allowVideos = true,
  accountType,
  clientId,
  clients = [],
}: {
  open: boolean;
  onClose: () => void;
  onPicked: (url: string) => void;
  onPickedVideo?: (video: PickedUploadedVideo) => void;
  defaultTab?: PickerTab;
  allowImages?: boolean;
  allowVideos?: boolean;
  accountType?: string | null;
  clientId?: string;
  clients?: Array<{ id: string; name: string }>;
}) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [active, setActive] = useState<PickerTab>(defaultTab || 'unsplash');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<StockAsset[]>([]);
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Uploaded videos tab state
  const [isAgency, setIsAgency] = useState(accountType === 'agency');
  const [availableClients, setAvailableClients] = useState<Array<{ id: string; name: string }>>(clients);
  const [selectedClientId, setSelectedClientId] = useState<string>(clientId || '');
  const [uploadQuery, setUploadQuery] = useState('');
  const [uploadedVideos, setUploadedVideos] = useState<UploadedVideoAsset[]>([]);
  const [loadingUploads, setLoadingUploads] = useState(false);

  // Reset tab & client selection each time the modal opens
  useEffect(() => {
    if (!open) return;
    setError(null);
    setUploadQuery('');
    setIsAgency(accountType === 'agency');
    if (clients.length > 0) {
      setAvailableClients(clients);
    }
    setSelectedClientId(clientId || '');

    api
      .getStockProviders()
      .then((response) => {
        const list: Provider[] = response.data || [];
        setProviders(list);

        if (defaultTab) {
          setActive(defaultTab);
          return;
        }
        const firstConfigured = allowImages ? list.find((p) => p.configured) : undefined;
        if (firstConfigured) {
          setActive(firstConfigured.provider);
        } else if (allowVideos) {
          setActive('uploads');
        }
      })
      .catch(() => {
        setProviders([]);
        if (defaultTab) setActive(defaultTab);
        else if (allowVideos) setActive('uploads');
      });
  }, [open, defaultTab, allowImages, allowVideos, accountType, clientId, clients]);

  const fetchUploadedVideos = useCallback(
    async (opts?: { clientId?: string; q?: string }) => {
      setLoadingUploads(true);
      setError(null);
      try {
        const response = await api.getUploadedVideos({
          clientId: opts?.clientId || undefined,
          q: opts?.q?.trim() || undefined,
        });
        const data = response.data || {};
        setIsAgency(Boolean(data.isAgency));
        if (Array.isArray(data.clients)) {
          setAvailableClients(data.clients);
        }
        if (data.isAgency && !opts?.clientId && data.selectedClientId) {
          setSelectedClientId(data.selectedClientId);
        }
        setUploadedVideos(Array.isArray(data.items) ? data.items : []);
      } catch (err: any) {
        setError(err.response?.data?.message || 'Could not load uploaded videos');
        setUploadedVideos([]);
      } finally {
        setLoadingUploads(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open || active !== 'uploads') return;
    fetchUploadedVideos({ clientId: selectedClientId || undefined, q: uploadQuery });
    // Intentionally omits uploadQuery so typing doesn't fire a query on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active, selectedClientId, fetchUploadedVideos]);

  const search = useCallback(async () => {
    if (active === 'uploads') {
      await fetchUploadedVideos({ clientId: selectedClientId || undefined, q: uploadQuery });
      return;
    }
    if (!query.trim()) return;
    setSearching(true);
    setError(null);
    try {
      const response = await api.searchStockMedia(active, query.trim());
      setResults(response.data || []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'That search did not work');
      setResults([]);
    } finally {
      setSearching(false);
    }
  }, [active, query, fetchUploadedVideos, selectedClientId, uploadQuery]);

  const pick = async (asset: StockAsset) => {
    setImporting(asset.id);
    setError(null);
    try {
      const response = await api.importStockMedia({
        provider: asset.provider,
        url: asset.fullUrl,
        downloadTrackingUrl: asset.downloadTrackingUrl,
        description: asset.description,
      });
      onPicked(response.data.url);
      onClose();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not bring that image across');
    } finally {
      setImporting(null);
    }
  };

  const pickUploadedVideo = (video: UploadedVideoAsset) => {
    if (onPickedVideo) {
      onPickedVideo({
        url: video.url,
        thumbnailUrl: video.thumbnailUrl,
        title: video.title,
        clientId: video.clientId,
      });
    } else {
      onPicked(video.url);
    }
    onClose();
  };

  const currentProvider = active !== 'uploads' ? providers.find((p) => p.provider === active) : null;
  const activeClientName = availableClients.find((c) => c.id === selectedClientId)?.name;

  const tabItems = [
    ...providers.map((provider) => ({
      id: provider.provider,
      label: provider.label,
      // A provider with no API key cannot be searched, so it is offered
      // greyed rather than hidden — otherwise the absence reads as a bug.
      disabled: !provider.configured || !allowImages,
    })),
    ...(allowVideos
      ? [
          {
            id: 'uploads' as const,
            label: 'Uploaded videos',
            disabled: false,
          },
        ]
      : []),
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Stock media"
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <Tabs
        items={tabItems}
        value={active}
        onChange={(id) => {
          setError(null);
          setActive(id as PickerTab);
        }}
        className="mb-4"
      />

      {active === 'uploads' ? (
        <>
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end">
            {isAgency && (
              <div className="sm:w-56">
                <Select
                  label="Client"
                  value={
                    selectedClientId ||
                    (availableClients.length === 0 ? UNASSIGNED_CLIENT_FILTER : '')
                  }
                  onChange={(e) => setSelectedClientId(e.target.value)}
                >
                  {availableClients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                  <option value={UNASSIGNED_CLIENT_FILTER}>Agency (no client)</option>
                </Select>
              </div>
            )}

            <div className="flex flex-1 gap-2">
              <Input
                placeholder="Filter uploaded videos by title or caption"
                value={uploadQuery}
                onChange={(e) => setUploadQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && search()}
                aria-label="Filter uploaded videos"
                className="flex-1"
              />
              <Button onClick={search} disabled={loadingUploads}>
                {loadingUploads ? <Spinner className="size-4" /> : <SearchIcon fontSize="small" />}
                Search
              </Button>
            </div>
          </div>

          {error && (
            <Alert tone="danger" onClose={() => setError(null)} className="mb-4">
              {error}
            </Alert>
          )}

          {loadingUploads ? (
            <div role="status" aria-label="Loading uploaded videos" className="grid grid-cols-2 gap-3 py-2 sm:grid-cols-3 md:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="aspect-video w-full" rounded="lg" />
              ))}
              <span className="sr-only">Loading uploaded videos…</span>
            </div>
          ) : uploadedVideos.length === 0 ? (
            <EmptyState
              title="No uploaded videos found"
              description={
                isAgency
                  ? selectedClientId === UNASSIGNED_CLIENT_FILTER
                    ? 'No agency videos without a client have been uploaded yet.'
                    : activeClientName
                      ? `No videos uploaded for ${activeClientName} yet.`
                      : 'Upload a video on a client post and it will appear here to reuse.'
                  : 'Videos you upload to posts will appear here so you can reuse them.'
              }
            />
          ) : (
            <div className="grid max-h-[420px] grid-cols-2 gap-3 overflow-y-auto sm:grid-cols-3">
              {uploadedVideos.map((video) => (
                <button
                  key={video.id}
                  type="button"
                  onClick={() => pickUploadedVideo(video)}
                  className="group relative overflow-hidden rounded-lg border border-border bg-black text-left transition-colors hover:border-brand"
                >
                  <div className="relative h-36 w-full bg-black">
                    <video
                      src={video.url}
                      poster={video.thumbnailUrl}
                      muted
                      playsInline
                      preload="metadata"
                      onMouseEnter={(e) => {
                        void e.currentTarget.play().catch(() => undefined);
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.pause();
                        e.currentTarget.currentTime = 0;
                      }}
                      className="block size-full object-cover"
                    />
                    <PlayIcon
                      className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-white opacity-85 transition-opacity group-hover:opacity-0"
                      style={{
                        fontSize: 36,
                        filter: 'drop-shadow(0 1px 4px rgba(0,0,0,.65))',
                      }}
                    />
                  </div>
                  <div className="bg-surface px-2.5 py-2">
                    <p
                      title={video.title}
                      className="truncate text-xs font-medium text-text"
                    >
                      {video.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-text-muted">
                      {new Date(video.createdAt).toLocaleDateString()}
                      {video.clientName ? ` · ${video.clientName}` : ''}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          {currentProvider && !currentProvider.configured && (
            <Alert tone="info" className="mb-4">
              {currentProvider.label} is not set up on this deployment. Add its API key to the
              server environment to search it from here.
            </Alert>
          )}

          <div className="mb-4 flex gap-2">
            <Input
              placeholder={active === 'giphy' ? 'Search GIFs' : 'Search photos'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && search()}
              disabled={!currentProvider?.configured || !allowImages}
              aria-label="Search stock media"
              className="flex-1"
            />
            <Button
              onClick={search}
              disabled={searching || !query.trim() || !currentProvider?.configured || !allowImages}
            >
              {searching ? <Spinner className="size-4" /> : <SearchIcon fontSize="small" />}
              Search
            </Button>
          </div>

          {error && (
            <Alert tone="danger" onClose={() => setError(null)} className="mb-4">
              {error}
            </Alert>
          )}

          {results.length === 0 ? (
            <EmptyState
              title={searching ? 'Searching…' : 'Nothing to show yet'}
              description={searching ? undefined : 'Search for something to see results.'}
            />
          ) : (
            <div
              // Two up on a phone. The picker sits inside a modal, so three columns
              // there leaves thumbnails too small to judge an image by.
              className="grid max-h-[420px] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3"
            >
              {results.map((asset) => (
                <button
                  key={asset.id}
                  type="button"
                  onClick={() => pick(asset)}
                  className="relative overflow-hidden rounded-lg border border-border transition-opacity"
                  style={{ opacity: importing === asset.id ? 0.5 : 1 }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={asset.thumbnailUrl}
                    alt={asset.description || ''}
                    loading="lazy"
                    className="block w-full"
                  />
                  {/* Unsplash asks that the photographer is credited wherever their
                      work is shown, so the name travels with the thumbnail. */}
                  {asset.author?.name && (
                    <span className="absolute inset-x-0 bottom-0 bg-black/55 px-2 py-1 text-left text-[0.7rem] text-white">
                      {asset.author.name}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
