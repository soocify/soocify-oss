'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/services/api';
import { useOrgChanged } from '@/hooks/useOrgChanged';

/** One file in the workspace media library. */
export interface LibraryAsset {
  id: string;
  url: string;
  storageKey: string;
  sizeBytes: number;
  mimeType: string | null;
  source: string;
  name: string | null;
  collection: string | null;
  tags: string[];
  createdAt: string;
}

export interface LibrarySummary {
  collections: { name: string; count: number }[];
  tags: { name: string; count: number }[];
  total: number;
  unsorted: number;
}

export type AssetKind = 'image' | 'video' | 'audio' | 'font' | 'gif' | 'file';

const FONT_EXT = /\.(ttf|otf|woff2?)$/i;

export function assetKind(asset: Pick<LibraryAsset, 'mimeType' | 'storageKey' | 'url'>): AssetKind {
  const mime = asset.mimeType || '';
  const key = asset.storageKey || asset.url || '';
  if (mime === 'image/gif') return 'gif';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('font/') || /font/.test(mime) || FONT_EXT.test(key)) return 'font';
  return 'file';
}

export function displayName(asset: Pick<LibraryAsset, 'name' | 'storageKey'>): string {
  return asset.name || asset.storageKey.split('/').pop() || 'Untitled';
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

export function formatTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest.toFixed(1).padStart(4, '0')}`;
}

export function errorText(err: any, fallback: string): string {
  return err?.response?.data?.message || err?.message || fallback;
}

/**
 * A copy of a stored file the page may draw on a canvas and read back.
 *
 * Storage is another origin with no CORS headers, so drawing its URL straight onto a
 * canvas taints it and every export fails. The backend proxy returns the same bytes
 * from our own origin.
 */
const safeUrlCache = new Map<string, Promise<string>>();
export function safeObjectUrl(url: string): Promise<string> {
  if (url.startsWith('blob:') || url.startsWith('data:')) return Promise.resolve(url);
  let pending = safeUrlCache.get(url);
  if (!pending) {
    pending = api
      .fetchMediaBlob(url)
      .then((res) => URL.createObjectURL(res.data as Blob))
      .catch((err) => {
        safeUrlCache.delete(url);
        throw err;
      });
    safeUrlCache.set(url, pending);
  }
  return pending;
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not read that image.'));
    image.src = src;
  });
}

/** Upload a file into the library and return the stored asset's URL. */
export async function saveToLibrary(file: Blob, name: string, collection?: string | null): Promise<string> {
  const res = await api.uploadToLibrary(file, name, collection);
  const url = res.data?.url;
  if (!url) throw new Error('The upload finished without a URL.');
  return url;
}

export function downloadBlob(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

/**
 * Remove the background from an image entirely in the browser (WebAssembly / ONNX,
 * zero external API key required) and save the transparent PNG to the Media Library.
 */
export async function removeBackground(imageUrl: string, onStatus?: (s: string) => void): Promise<string> {
  onStatus?.('Loading image…');
  const blobUrl = await safeObjectUrl(imageUrl);
  const inputBlob = await fetch(blobUrl).then((r) => r.blob());

  onStatus?.('Loading background removal model…');
  const { removeBackground: runLocal } = await import('@imgly/background-removal');
  const cutoutBlob = await runLocal(inputBlob, {
    output: { format: 'image/png', quality: 0.92 },
    progress: (key: string, current: number, total: number) => {
      if (total > 0 && key.startsWith('fetch:')) {
        const pct = Math.min(100, Math.round((current / total) * 100));
        onStatus?.(`Downloading model (${pct}%)…`);
      } else {
        onStatus?.('Removing background…');
      }
    },
  });

  onStatus?.('Saving cutout to library…');
  const baseName = (imageUrl.split('/').pop() || 'image').split('?')[0].replace(/\.[^.]+$/, '');
  return saveToLibrary(cutoutBlob, `${baseName}-cutout.png`, 'Cutouts');
}

/** Library files, refetched whenever the filter changes. */
export function useLibrary(filter: { collection?: string; tag?: string; q?: string; kind?: string }) {
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [summary, setSummary] = useState<LibrarySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(filter);

  /** `quiet` refreshes in place, for pushed changes. */
  const reload = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const [list, sum] = await Promise.all([
        api.getLibraryAssets({ ...JSON.parse(key), limit: 500 }),
        api.getLibrarySummary(),
      ]);
      setAssets(Array.isArray(list.data) ? list.data : []);
      setSummary(sum.data ?? null);
    } catch (err) {
      setError(errorText(err, 'Could not load the media library.'));
    } finally {
      setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    const t = setTimeout(reload, 200);
    return () => clearTimeout(t);
  }, [reload]);

  // A teammate uploaded, renamed, tagged or deleted something.
  useOrgChanged(['media', 'storage'], () => reload(true));

  return { assets, summary, loading, error, reload, setAssets };
}

/** Family name a library font is registered under. */
export function fontFamilyFor(asset: Pick<LibraryAsset, 'name' | 'storageKey'>): string {
  return displayName(asset).replace(FONT_EXT, '').replace(/[^\w\s-]/g, '').trim() || 'Custom font';
}

const loadedFonts = new Set<string>();
/** Register the workspace's uploaded fonts with the page so canvases can use them. */
export function useLibraryFonts() {
  const [fonts, setFonts] = useState<{ family: string; asset: LibraryAsset }[]>([]);

  useEffect(() => {
    let cancelled = false;
    api
      .getLibraryAssets({ kind: 'font', limit: 200 })
      .then(async (res) => {
        const list: LibraryAsset[] = Array.isArray(res.data) ? res.data : [];
        const ready: { family: string; asset: LibraryAsset }[] = [];
        for (const asset of list) {
          const family = fontFamilyFor(asset);
          try {
            if (!loadedFonts.has(family)) {
              const src = await safeObjectUrl(asset.url);
              const face = new FontFace(family, `url(${src})`);
              await face.load();
              document.fonts.add(face);
              loadedFonts.add(family);
            }
            ready.push({ family, asset });
          } catch {
            // A broken font file is skipped rather than failing the whole list.
          }
        }
        if (!cancelled) setFonts(ready);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return fonts;
}

export const BUILT_IN_FONTS = [
  'Inter',
  'Arial',
  'Helvetica',
  'Georgia',
  'Times New Roman',
  'Courier New',
  'Impact',
  'Arial Black',
  'Trebuchet MS',
  'Verdana',
];
