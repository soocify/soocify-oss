'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from '@/utils/toast';
import { Button, Dropdown, IconButton, MenuDivider, MenuItem, Modal, Select, Spinner, Switch, Tooltip, cn } from '@/components/ui';
import { LibraryPicker } from './LibraryPicker';
import {
  EditorDoc,
  ImageCache,
  ImageLayer,
  Layer,
  LayerAnimation,
  Page,
  SIZE_PRESETS,
  ShapeLayer,
  TextLayer,
  exportGif,
  newDoc,
  newImageLayer,
  newPage,
  newShapeLayer,
  newTextLayer,
  pageToBlob,
  renderPage,
  uid,
} from './editorModel';
import { BUILT_IN_FONTS, downloadBlob, errorText, removeBackground, saveToLibrary, useLibraryFonts } from './shared';

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'rotate';

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

export function ImageEditor({
  initialDoc,
  addImageUrl,
  onConsumedImage,
}: {
  /** Start from this document (a meme template, say). */
  initialDoc?: EditorDoc | null;
  /** Add this stored image to the current page when it arrives. */
  addImageUrl?: string | null;
  onConsumedImage?: () => void;
}) {
  const [doc, setDoc] = useState<EditorDoc>(() => initialDoc ?? newDoc());
  const [past, setPast] = useState<EditorDoc[]>([]);
  const [future, setFuture] = useState<EditorDoc[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [scale, setScale] = useState(0.5);
  const images = useMemo(() => new ImageCache(), []);
  const fonts = useLibraryFonts();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ handle: Handle; start: { x: number; y: number }; layer: Layer; before: EditorDoc } | null>(null);

  const page = doc.pages[Math.min(pageIndex, doc.pages.length - 1)];
  const selected = page.layers.find((l) => l.id === selectedId) || null;

  // A new document from outside (meme maker) replaces the current one.
  useEffect(() => {
    if (initialDoc) {
      setDoc(initialDoc);
      setPast([]);
      setFuture([]);
      setPageIndex(0);
      setSelectedId(null);
    }
  }, [initialDoc]);

  /** Change with undo. */
  const commit = useCallback((next: EditorDoc, before?: EditorDoc) => {
    setPast((p) => [...p.slice(-49), before ?? docRef.current]);
    setFuture([]);
    setDoc(next);
  }, []);
  const docRef = useRef(doc);
  docRef.current = doc;

  const updatePage = (fn: (p: Page) => Page, live = false) => {
    const next = { ...doc, pages: doc.pages.map((p, i) => (i === pageIndex ? fn(clone(p)) : p)) };
    if (live) setDoc(next);
    else commit(next);
  };

  const updateLayer = (id: string, patch: Partial<Layer>, live = false) =>
    updatePage((p) => ({ ...p, layers: p.layers.map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l)) }), live);

  const addLayer = (layer: Layer) => {
    updatePage((p) => ({ ...p, layers: [...p.layers, layer] }));
    setSelectedId(layer.id);
  };

  const undo = () => {
    if (!past.length) return;
    setFuture((f) => [doc, ...f]);
    setDoc(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
  };
  const redo = () => {
    if (!future.length) return;
    setPast((p) => [...p, doc]);
    setDoc(future[0]);
    setFuture((f) => f.slice(1));
  };

  // Fit the page in the available space.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const fit = () => {
      const pad = 48;
      const s = Math.min((el.clientWidth - pad) / doc.width, (Math.max(360, el.clientHeight) - pad) / doc.height);
      setScale(Math.max(0.05, Math.min(1, s)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc.width, doc.height]);

  // Draw.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    const draw = () => {
      if (cancelled) return;
      const ctx = canvas.getContext('2d');
      if (ctx) renderPage(ctx, doc, page, images);
    };
    draw();
    images.loadAll({ ...doc, pages: [page] }).then(draw);
    document.fonts?.ready.then(draw);
    return () => {
      cancelled = true;
    };
  }, [doc, page, images, fonts]);

  // Take an image handed in from the library.
  useEffect(() => {
    if (!addImageUrl) return;
    addImage(addImageUrl).finally(() => onConsumedImage?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addImageUrl]);

  const addImage = async (url: string) => {
    setBusy('Loading image…');
    try {
      const img = await images.load(url);
      addLayer(newImageLayer(doc, url, { width: img.naturalWidth, height: img.naturalHeight }));
    } catch (err) {
      toast.error(errorText(err, 'Could not load that image.'));
    } finally {
      setBusy(null);
    }
  };

  // ---- Pointer interaction -------------------------------------------------
  const toDoc = (e: { clientX: number; clientY: number }) => {
    const rect = stageRef.current!.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / scale, y: (e.clientY - rect.top) / scale };
  };

  const hitTest = (pt: { x: number; y: number }): Layer | null => {
    for (let i = page.layers.length - 1; i >= 0; i--) {
      const l = page.layers[i];
      if (!l.visible) continue;
      const cx = l.x + l.w / 2;
      const cy = l.y + l.h / 2;
      const a = (-l.rotation * Math.PI) / 180;
      const dx = pt.x - cx;
      const dy = pt.y - cy;
      const lx = dx * Math.cos(a) - dy * Math.sin(a);
      const ly = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(lx) <= l.w / 2 + 4 && Math.abs(ly) <= l.h / 2 + 4) return l;
    }
    return null;
  };

  const startDrag = (e: React.PointerEvent, handle: Handle, layer: Layer) => {
    if (layer.locked) return;
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { handle, start: toDoc(e), layer: clone(layer), before: doc };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = toDoc(e);
    const dx = pt.x - drag.start.x;
    const dy = pt.y - drag.start.y;
    const l = drag.layer;
    let patch: Partial<Layer> = {};
    const snap = (v: number, target: number) => (Math.abs(v - target) < 8 / scale ? target : v);
    if (drag.handle === 'move') {
      let x = l.x + dx;
      let y = l.y + dy;
      // Snap centre and edges to the page centre and edges.
      x = snap(x + l.w / 2, doc.width / 2) - l.w / 2;
      y = snap(y + l.h / 2, doc.height / 2) - l.h / 2;
      x = snap(x, 0);
      y = snap(y, 0);
      x = snap(x + l.w, doc.width) - l.w;
      y = snap(y + l.h, doc.height) - l.h;
      patch = { x: Math.round(x), y: Math.round(y) };
    } else if (drag.handle === 'rotate') {
      const cx = l.x + l.w / 2;
      const cy = l.y + l.h / 2;
      let deg = (Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI + 90;
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      else deg = Math.abs(deg % 90) < 4 ? Math.round(deg / 90) * 90 : deg;
      patch = { rotation: Math.round(deg) };
    } else {
      const keepRatio = l.type === 'image' ? !e.shiftKey : e.shiftKey;
      let { x, y, w, h } = l;
      if (drag.handle.includes('e')) w = l.w + dx;
      if (drag.handle.includes('w')) {
        w = l.w - dx;
        x = l.x + dx;
      }
      if (drag.handle.includes('s')) h = l.h + dy;
      if (drag.handle.includes('n')) {
        h = l.h - dy;
        y = l.y + dy;
      }
      if (keepRatio) {
        const ratio = l.w / l.h;
        if (Math.abs(w / l.w) > Math.abs(h / l.h)) h = w / ratio;
        else w = h * ratio;
        if (drag.handle.includes('w')) x = l.x + l.w - w;
        if (drag.handle.includes('n')) y = l.y + l.h - h;
      }
      w = Math.max(12, w);
      h = Math.max(l.type === 'shape' && (l as ShapeLayer).shape === 'line' ? 2 : 12, h);
      patch = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
      if (l.type === 'text' && !e.altKey) {
        // Corner drags scale the type with the box, as people expect.
        const f = w / l.w;
        (patch as Partial<TextLayer>).fontSize = Math.max(6, Math.round((l as TextLayer).fontSize * (keepRatio ? f : 1)));
      }
    }
    updateLayer(l.id, patch, true);
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (JSON.stringify(drag.before) !== JSON.stringify(docRef.current)) {
      setPast((p) => [...p.slice(-49), drag.before]);
      setFuture([]);
    }
  };

  // ---- Keyboard ---------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (!selected) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeLayer(selected.id);
      } else if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateLayer(selected);
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        updateLayer(selected.id, { x: selected.x + dx, y: selected.y + dy });
      } else if (e.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const removeLayer = (id: string) => {
    updatePage((p) => ({ ...p, layers: p.layers.filter((l) => l.id !== id) }));
    setSelectedId(null);
  };
  const duplicateLayer = (l: Layer) => addLayer({ ...clone(l), id: uid(), x: l.x + 24, y: l.y + 24, name: `${l.name} copy` });
  const moveLayer = (id: string, dir: 1 | -1) =>
    updatePage((p) => {
      const i = p.layers.findIndex((l) => l.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= p.layers.length) return p;
      const layers = [...p.layers];
      [layers[i], layers[j]] = [layers[j], layers[i]];
      return { ...p, layers };
    });

  // ---- Pages ---------------------------------------------------------------------
  const addPage = (copyCurrent = false) => {
    const fresh: Page = copyCurrent
      ? { ...clone(page), id: uid(), layers: page.layers.map((l) => ({ ...clone(l), id: uid() })) }
      : newPage(page.background);
    const pages = [...doc.pages];
    pages.splice(pageIndex + 1, 0, fresh);
    commit({ ...doc, pages });
    setPageIndex(pageIndex + 1);
    setSelectedId(null);
  };
  const removePage = (i: number) => {
    if (doc.pages.length === 1) return;
    commit({ ...doc, pages: doc.pages.filter((_, j) => j !== i) });
    setPageIndex(Math.max(0, Math.min(i, doc.pages.length - 2)));
    setSelectedId(null);
  };
  const movePage = (i: number, dir: 1 | -1) => {
    const j = i + dir;
    if (j < 0 || j >= doc.pages.length) return;
    const pages = [...doc.pages];
    [pages[i], pages[j]] = [pages[j], pages[i]];
    commit({ ...doc, pages });
    setPageIndex(j);
  };

  // ---- Export ---------------------------------------------------------------------
  const savePng = async (mode: 'download' | 'library', all = false) => {
    setBusy(all ? 'Exporting pages…' : 'Exporting…');
    try {
      const pages = all ? doc.pages : [page];
      for (const [i, p] of pages.entries()) {
        const blob = await pageToBlob(doc, p, images);
        const name = `design-${Date.now()}${pages.length > 1 ? `-${i + 1}` : ''}.png`;
        if (mode === 'download') downloadBlob(blob, name);
        else await saveToLibrary(blob, name);
      }
      if (mode === 'library') toast.success(pages.length > 1 ? `${pages.length} images saved to your library` : 'Saved to your library');
    } catch (err) {
      toast.error(errorText(err, 'Export failed.'));
    } finally {
      setBusy(null);
    }
  };

  const runRemoveBg = async (layer: ImageLayer) => {
    try {
      const url = await removeBackground(layer.url, setBusy);
      await images.load(url);
      updateLayer(layer.id, { url, fit: 'contain' } as Partial<ImageLayer>);
      toast.success('Background removed');
    } catch (err) {
      toast.error(errorText(err, 'Background removal failed.'));
    } finally {
      setBusy(null);
    }
  };

  const fontOptions = [...fonts.map((f) => f.family), ...BUILT_IN_FONTS];

  return (
    <div className="flex flex-col gap-3">
      {/* Top bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-[14px] border border-border bg-surface px-3 py-2">
        <Select
          aria-label="Canvas size"
          className="h-8 w-[230px] text-[13px]"
          value={`${doc.width}x${doc.height}`}
          onChange={(e) => {
            const [w, h] = e.target.value.split('x').map(Number);
            commit({ ...doc, width: w, height: h });
          }}
        >
          {SIZE_PRESETS.map((p) => (
            <option key={p.label} value={`${p.width}x${p.height}`}>
              {p.label}
            </option>
          ))}
          {!SIZE_PRESETS.some((p) => p.width === doc.width && p.height === doc.height) && (
            <option value={`${doc.width}x${doc.height}`}>
              Custom · {doc.width}×{doc.height}
            </option>
          )}
        </Select>
        <div className="mx-1 h-5 w-px bg-border" />
        <Tooltip title="Undo (⌘Z)">
          <IconButton label="Undo" onClick={undo} disabled={!past.length}>
            ↶
          </IconButton>
        </Tooltip>
        <Tooltip title="Redo (⇧⌘Z)">
          <IconButton label="Redo" onClick={redo} disabled={!future.length}>
            ↷
          </IconButton>
        </Tooltip>
        <div className="ml-auto flex items-center gap-2">
          {busy && (
            <span className="flex items-center gap-2 text-[13px] text-muted">
              <Spinner /> {busy}
            </span>
          )}
          <Button size="sm" onClick={() => setGifOpen(true)} disabled={!!busy}>
            Export GIF
          </Button>
          <Dropdown
            align="right"
            trigger={({ toggle }) => (
              <Button size="sm" variant="primary" disabled={!!busy} onClick={toggle}>
                Export ▾
              </Button>
            )}
          >
            {(close) => (
              <>
                <MenuItem onClick={() => { close(); savePng('library'); }}>Save this page to library</MenuItem>
                {doc.pages.length > 1 && (
                  <MenuItem onClick={() => { close(); savePng('library', true); }}>Save all {doc.pages.length} pages to library</MenuItem>
                )}
                <MenuDivider />
                <MenuItem onClick={() => { close(); savePng('download'); }}>Download PNG</MenuItem>
                {doc.pages.length > 1 && (
                  <MenuItem onClick={() => { close(); savePng('download', true); }}>Download all pages</MenuItem>
                )}
              </>
            )}
          </Dropdown>
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-[64px_1fr_300px]">
        {/* Tool rail */}
        <div className="flex flex-row gap-1.5 rounded-[14px] border border-border bg-surface p-1.5 xl:flex-col">
          <ToolButton label="Text" icon="T" onClick={() => addLayer(newTextLayer(doc))} />
          <ToolButton
            label="Heading"
            icon="H"
            onClick={() => addLayer(newTextLayer(doc, { text: 'Big headline', fontSize: Math.round(doc.width / 9), fontWeight: 900, name: 'Heading' }))}
          />
          <ToolButton label="Image" icon="🖼" onClick={() => setPickerOpen(true)} />
          <ToolButton label="Box" icon="▭" onClick={() => addLayer(newShapeLayer(doc, 'rect'))} />
          <ToolButton label="Circle" icon="◯" onClick={() => addLayer(newShapeLayer(doc, 'ellipse'))} />
          <ToolButton label="Line" icon="—" onClick={() => addLayer(newShapeLayer(doc, 'line'))} />
        </div>

        {/* Stage */}
        <div
          ref={wrapRef}
          className="relative flex min-h-[460px] items-center justify-center overflow-hidden rounded-[14px] border border-border bg-[repeating-conic-gradient(#8881_0_25%,transparent_0_50%)] bg-[length:24px_24px] xl:h-[calc(100vh-330px)]"
          onPointerDown={() => setSelectedId(null)}
        >
          <div
            ref={stageRef}
            className="relative shadow-xl"
            style={{ width: doc.width * scale, height: doc.height * scale }}
            onPointerDown={(e) => {
              e.stopPropagation();
              const hit = hitTest(toDoc(e));
              setSelectedId(hit?.id ?? null);
              if (hit) startDrag(e, 'move', hit);
            }}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onDoubleClick={() => {
              if (selected?.type === 'text') document.getElementById('studio-text-input')?.focus();
            }}
          >
            <canvas
              ref={canvasRef}
              width={doc.width}
              height={doc.height}
              style={{ width: doc.width * scale, height: doc.height * scale }}
              className="block"
            />
            {selected && selected.visible && (
              <SelectionBox layer={selected} scale={scale} onHandle={(e, h) => startDrag(e, h, selected)} />
            )}
          </div>
          {page.layers.length === 0 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-6 text-center text-[13px] text-muted">
              Add text, an image or a shape from the left to start.
            </div>
          )}
        </div>

        {/* Inspector */}
        <div className="flex max-h-[calc(100vh-330px)] min-h-[460px] flex-col gap-3 overflow-y-auto rounded-[14px] border border-border bg-surface p-3">
          {selected ? (
            <LayerInspector
              layer={selected}
              fonts={fontOptions}
              onChange={(patch) => updateLayer(selected.id, patch)}
              onDelete={() => removeLayer(selected.id)}
              onDuplicate={() => duplicateLayer(selected)}
              onRemoveBg={selected.type === 'image' ? () => runRemoveBg(selected) : undefined}
              busy={!!busy}
            />
          ) : (
            <PageInspector page={page} onChange={(patch) => updatePage((p) => ({ ...p, ...patch }))} />
          )}
          <div className="border-t border-border pt-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-subtle">Layers</p>
            {page.layers.length === 0 && <p className="text-xs text-muted">No layers yet.</p>}
            <ul className="flex flex-col gap-1">
              {[...page.layers].reverse().map((l) => (
                <li
                  key={l.id}
                  className={cn(
                    'flex items-center gap-1.5 rounded-[8px] px-2 py-1 text-[13px]',
                    l.id === selectedId ? 'bg-surface-muted text-text' : 'text-muted hover:bg-surface-muted',
                  )}
                >
                  <button type="button" className="flex-1 truncate text-left" onClick={() => setSelectedId(l.id)}>
                    <span className="mr-1.5 opacity-60">{l.type === 'text' ? 'T' : l.type === 'image' ? '🖼' : '▭'}</span>
                    {l.type === 'text' ? (l as TextLayer).text.slice(0, 24) || 'Text' : l.name}
                  </button>
                  <MiniButton label="Move up" onClick={() => moveLayer(l.id, 1)}>
                    ↑
                  </MiniButton>
                  <MiniButton label="Move down" onClick={() => moveLayer(l.id, -1)}>
                    ↓
                  </MiniButton>
                  <MiniButton label={l.visible ? 'Hide' : 'Show'} onClick={() => updateLayer(l.id, { visible: !l.visible })}>
                    {l.visible ? '👁' : '◌'}
                  </MiniButton>
                  <MiniButton label={l.locked ? 'Unlock' : 'Lock'} onClick={() => updateLayer(l.id, { locked: !l.locked })}>
                    {l.locked ? '🔒' : '🔓'}
                  </MiniButton>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Pages */}
      <div className="flex items-center gap-3 overflow-x-auto rounded-[14px] border border-border bg-surface p-2">
        {doc.pages.map((p, i) => (
          <div key={p.id} className="group relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setPageIndex(i);
                setSelectedId(null);
              }}
              className={cn(
                'block overflow-hidden rounded-[8px] border-2',
                i === pageIndex ? 'border-accent' : 'border-transparent hover:border-border-strong',
              )}
            >
              <PageThumb doc={doc} page={p} images={images} />
            </button>
            <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[10px] text-white">{i + 1}</span>
            <div className="absolute inset-x-0 bottom-0 hidden justify-center gap-0.5 bg-black/60 py-0.5 group-hover:flex">
              <MiniButton label="Move left" onClick={() => movePage(i, -1)} light>
                ◀
              </MiniButton>
              <MiniButton label="Delete page" onClick={() => removePage(i)} light>
                ✕
              </MiniButton>
              <MiniButton label="Move right" onClick={() => movePage(i, 1)} light>
                ▶
              </MiniButton>
            </div>
          </div>
        ))}
        <div className="flex shrink-0 flex-col gap-1">
          <Button size="sm" onClick={() => addPage(false)}>
            + Page
          </Button>
          <Button size="sm" variant="ghost" onClick={() => addPage(true)}>
            Duplicate
          </Button>
        </div>
        <p className="ml-2 hidden max-w-[260px] text-xs text-muted md:block">
          Pages become a carousel when saved, or frames when you export a GIF.
        </p>
      </div>

      <LibraryPicker open={pickerOpen} kind="image" onClose={() => setPickerOpen(false)} onPick={(a) => addImage(a.url)} />
      <GifDialog open={gifOpen} onClose={() => setGifOpen(false)} doc={doc} images={images} />
    </div>
  );
}

function ToolButton({ label, icon, onClick }: { label: string; icon: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-14 flex-col items-center gap-0.5 rounded-[10px] py-2 text-muted hover:bg-surface-muted hover:text-text"
    >
      <span className="text-lg leading-none">{icon}</span>
      <span className="text-[10px] font-medium">{label}</span>
    </button>
  );
}

function MiniButton({ label, onClick, children, light }: { label: string; onClick: () => void; children: React.ReactNode; light?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn('rounded px-1 text-[11px]', light ? 'text-white hover:bg-white/20' : 'text-subtle hover:bg-surface hover:text-text')}
    >
      {children}
    </button>
  );
}

function SelectionBox({
  layer,
  scale,
  onHandle,
}: {
  layer: Layer;
  scale: number;
  onHandle: (e: React.PointerEvent, h: Handle) => void;
}) {
  const style: React.CSSProperties = {
    left: layer.x * scale,
    top: layer.y * scale,
    width: layer.w * scale,
    height: layer.h * scale,
    transform: `rotate(${layer.rotation}deg)`,
  };
  const handle = (h: Handle, cls: string) => (
    <span
      onPointerDown={(e) => onHandle(e, h)}
      className={cn('absolute h-3 w-3 rounded-full border-2 border-accent bg-white shadow', cls)}
    />
  );
  return (
    <div className="pointer-events-none absolute" style={style}>
      <div className={cn('absolute inset-0 border-2', layer.locked ? 'border-dashed border-muted' : 'border-accent')} />
      {!layer.locked && (
        <div className="pointer-events-auto">
          {handle('nw', '-left-1.5 -top-1.5 cursor-nwse-resize')}
          {handle('ne', '-right-1.5 -top-1.5 cursor-nesw-resize')}
          {handle('sw', '-bottom-1.5 -left-1.5 cursor-nesw-resize')}
          {handle('se', '-bottom-1.5 -right-1.5 cursor-nwse-resize')}
          <span
            onPointerDown={(e) => onHandle(e, 'rotate')}
            title="Rotate (hold Shift for 15° steps)"
            className="absolute -top-8 left-1/2 flex h-5 w-5 -translate-x-1/2 cursor-grab items-center justify-center rounded-full border-2 border-accent bg-white text-[10px] text-accent shadow"
          >
            ⟳
          </span>
        </div>
      )}
    </div>
  );
}

function PageThumb({ doc, page, images }: { doc: EditorDoc; page: Page; images: ImageCache }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const h = 72;
  const w = Math.round((doc.width / doc.height) * h);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const full = document.createElement('canvas');
    full.width = doc.width;
    full.height = doc.height;
    const draw = () => {
      renderPage(full.getContext('2d')!, doc, page, images);
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(full, 0, 0, w, h);
    };
    const t = setTimeout(draw, 120);
    images.loadAll({ ...doc, pages: [page] }).then(draw);
    return () => clearTimeout(t);
  }, [doc, page, images, w]);
  return <canvas ref={ref} width={w} height={h} style={{ width: w, height: h }} className="block bg-surface-muted" />;
}

// ---- Inspectors ------------------------------------------------------------------

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-3 text-[13px] text-muted">
      <span className="shrink-0">{label}</span>
      <div className="flex min-w-0 flex-1 justify-end">{children}</div>
    </label>
  );
}

const inputCls =
  'h-8 w-full min-w-0 rounded-[8px] border border-border bg-surface px-2 text-[13px] text-text outline-none focus:border-accent';

function NumberInput({ value, onChange, min, max, step = 1 }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  return (
    <input
      type="number"
      className={cn(inputCls, 'w-20')}
      value={Number.isFinite(value) ? value : 0}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

function ColorInput({ value, onChange, allowNone }: { value: string | null; onChange: (v: string | null) => void; allowNone?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      {allowNone && (
        <button
          type="button"
          onClick={() => onChange(value ? null : '#000000')}
          className={cn('rounded border px-1.5 text-[11px]', value ? 'border-border text-muted' : 'border-accent text-accent')}
        >
          {value ? 'On' : 'None'}
        </button>
      )}
      <input
        type="color"
        value={value && value.startsWith('#') ? value.slice(0, 7) : '#000000'}
        onChange={(e) => onChange(e.target.value)}
        disabled={allowNone && !value}
        className="h-8 w-10 cursor-pointer rounded border border-border bg-transparent p-0.5 disabled:opacity-40"
      />
    </div>
  );
}

const ANIMATIONS: { value: LayerAnimation; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'fade', label: 'Fade in' },
  { value: 'slide-up', label: 'Slide up' },
  { value: 'slide-left', label: 'Slide in' },
  { value: 'pop', label: 'Pop' },
  { value: 'blink', label: 'Blink' },
];

function LayerInspector({
  layer,
  fonts,
  onChange,
  onDelete,
  onDuplicate,
  onRemoveBg,
  busy,
}: {
  layer: Layer;
  fonts: string[];
  onChange: (patch: Partial<Layer>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onRemoveBg?: () => void;
  busy: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-text">{layer.type === 'text' ? 'Text' : layer.type === 'image' ? 'Image' : 'Shape'}</p>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={onDuplicate}>
            Duplicate
          </Button>
          <Button size="sm" variant="ghost" onClick={onDelete} className="text-danger">
            Delete
          </Button>
        </div>
      </div>

      {layer.type === 'text' && (
        <>
          <textarea
            id="studio-text-input"
            className={cn(inputCls, 'h-24 resize-y py-1.5')}
            value={layer.text}
            onChange={(e) => onChange({ text: e.target.value } as Partial<TextLayer>)}
          />
          <Row label="Font">
            <select className={inputCls} value={layer.fontFamily} onChange={(e) => onChange({ fontFamily: e.target.value } as Partial<TextLayer>)}>
              {fonts.map((f) => (
                <option key={f} value={f} style={{ fontFamily: f }}>
                  {f}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Size / weight">
            <div className="flex gap-1.5">
              <NumberInput value={layer.fontSize} min={6} max={600} onChange={(v) => onChange({ fontSize: v } as Partial<TextLayer>)} />
              <select className={cn(inputCls, 'w-24')} value={layer.fontWeight} onChange={(e) => onChange({ fontWeight: Number(e.target.value) as TextLayer['fontWeight'] } as Partial<TextLayer>)}>
                <option value={400}>Regular</option>
                <option value={600}>Semibold</option>
                <option value={700}>Bold</option>
                <option value={900}>Black</option>
              </select>
            </div>
          </Row>
          <Row label="Colour">
            <ColorInput value={layer.color} onChange={(v) => onChange({ color: v || '#ffffff' } as Partial<TextLayer>)} />
          </Row>
          <Row label="Align">
            <div className="flex gap-1">
              {(['left', 'center', 'right'] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => onChange({ align: a } as Partial<TextLayer>)}
                  className={cn('h-8 w-8 rounded border text-xs', layer.align === a ? 'border-accent text-accent' : 'border-border text-muted')}
                >
                  {a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'}
                </button>
              ))}
              {(['top', 'middle', 'bottom'] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => onChange({ vAlign: a } as Partial<TextLayer>)}
                  className={cn('h-8 w-8 rounded border text-xs', layer.vAlign === a ? 'border-accent text-accent' : 'border-border text-muted')}
                >
                  {a === 'top' ? '⤒' : a === 'middle' ? '↕' : '⤓'}
                </button>
              ))}
            </div>
          </Row>
          <Row label="Line height">
            <NumberInput value={layer.lineHeight} step={0.05} min={0.6} max={3} onChange={(v) => onChange({ lineHeight: v } as Partial<TextLayer>)} />
          </Row>
          <Row label="Letter spacing">
            <NumberInput value={layer.letterSpacing} min={-20} max={60} onChange={(v) => onChange({ letterSpacing: v } as Partial<TextLayer>)} />
          </Row>
          <Row label="Outline">
            <div className="flex items-center gap-1.5">
              <NumberInput value={layer.strokeWidth} min={0} max={40} onChange={(v) => onChange({ strokeWidth: v } as Partial<TextLayer>)} />
              <ColorInput value={layer.strokeColor} onChange={(v) => onChange({ strokeColor: v || '#000000' } as Partial<TextLayer>)} />
            </div>
          </Row>
          <Row label="Highlight">
            <ColorInput allowNone value={layer.background} onChange={(v) => onChange({ background: v, padding: v ? Math.max(layer.padding, 16) : layer.padding } as Partial<TextLayer>)} />
          </Row>
          <div className="flex flex-wrap gap-4 text-[13px] text-muted">
            <span className="flex items-center gap-2">
              <Switch checked={layer.uppercase} onChange={(v) => onChange({ uppercase: v } as Partial<TextLayer>)} label="Uppercase" /> ALL CAPS
            </span>
            <span className="flex items-center gap-2">
              <Switch checked={layer.italic} onChange={(v) => onChange({ italic: v } as Partial<TextLayer>)} label="Italic" /> Italic
            </span>
            <span className="flex items-center gap-2">
              <Switch checked={layer.shadow} onChange={(v) => onChange({ shadow: v } as Partial<TextLayer>)} label="Shadow" /> Shadow
            </span>
          </div>
        </>
      )}

      {layer.type === 'image' && (
        <>
          {onRemoveBg && (
            <Button onClick={onRemoveBg} disabled={busy}>
              ✂︎ Remove background
            </Button>
          )}
          <Row label="Fit">
            <select className={inputCls} value={layer.fit} onChange={(e) => onChange({ fit: e.target.value as ImageLayer['fit'] } as Partial<ImageLayer>)}>
              <option value="cover">Fill box (crop)</option>
              <option value="contain">Fit inside</option>
            </select>
          </Row>
          <Row label="Corner radius">
            <NumberInput value={layer.radius} min={0} max={2000} onChange={(v) => onChange({ radius: v } as Partial<ImageLayer>)} />
          </Row>
          <span className="flex items-center gap-2 text-[13px] text-muted">
            <Switch checked={layer.flipX} onChange={(v) => onChange({ flipX: v } as Partial<ImageLayer>)} label="Flip" /> Flip horizontally
          </span>
        </>
      )}

      {layer.type === 'shape' && (
        <>
          <Row label="Fill">
            <ColorInput value={layer.fill} onChange={(v) => onChange({ fill: v || '#000000' } as Partial<ShapeLayer>)} />
          </Row>
          {layer.shape !== 'line' && (
            <Row label="Border">
              <div className="flex items-center gap-1.5">
                <NumberInput value={layer.strokeWidth} min={0} max={100} onChange={(v) => onChange({ strokeWidth: v } as Partial<ShapeLayer>)} />
                <ColorInput value={layer.stroke} onChange={(v) => onChange({ stroke: v || '#000000' } as Partial<ShapeLayer>)} />
              </div>
            </Row>
          )}
          {layer.shape === 'rect' && (
            <Row label="Corner radius">
              <NumberInput value={layer.radius} min={0} max={2000} onChange={(v) => onChange({ radius: v } as Partial<ShapeLayer>)} />
            </Row>
          )}
        </>
      )}

      <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
        <Row label="X">
          <NumberInput value={layer.x} onChange={(v) => onChange({ x: v })} />
        </Row>
        <Row label="Y">
          <NumberInput value={layer.y} onChange={(v) => onChange({ y: v })} />
        </Row>
        <Row label="W">
          <NumberInput value={layer.w} min={2} onChange={(v) => onChange({ w: v })} />
        </Row>
        <Row label="H">
          <NumberInput value={layer.h} min={2} onChange={(v) => onChange({ h: v })} />
        </Row>
      </div>
      <Row label="Rotation">
        <NumberInput value={layer.rotation} min={-360} max={360} onChange={(v) => onChange({ rotation: v })} />
      </Row>
      <Row label={`Opacity ${Math.round(layer.opacity * 100)}%`}>
        <input type="range" min={0} max={1} step={0.01} value={layer.opacity} onChange={(e) => onChange({ opacity: Number(e.target.value) })} className="w-36 accent-[var(--color-accent,#f97316)]" />
      </Row>
      <Row label="GIF animation">
        <select className={inputCls} value={layer.animation} onChange={(e) => onChange({ animation: e.target.value as LayerAnimation })}>
          {ANIMATIONS.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
      </Row>
    </div>
  );
}

function PageInspector({ page, onChange }: { page: Page; onChange: (patch: Partial<Page>) => void }) {
  const swatches = ['#111827', '#ffffff', '#F97316', '#FDE68A', '#DBEAFE', '#DCFCE7', '#FCE7F3', '#000000', 'transparent'];
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-semibold text-text">Page</p>
      <p className="text-xs text-muted">Click a layer on the canvas to edit it. Drag to move, corners to resize, the top handle to rotate.</p>
      <Row label="Background">
        <ColorInput value={page.background === 'transparent' ? '#ffffff' : page.background} onChange={(v) => onChange({ background: v || '#ffffff' })} />
      </Row>
      <div className="flex flex-wrap gap-1.5">
        {swatches.map((c) => (
          <button
            key={c}
            type="button"
            title={c === 'transparent' ? 'Transparent' : c}
            onClick={() => onChange({ background: c })}
            className={cn(
              'h-7 w-7 rounded-full border',
              page.background === c ? 'border-accent ring-2 ring-accent' : 'border-border',
              c === 'transparent' && 'bg-[repeating-conic-gradient(#8884_0_25%,transparent_0_50%)] bg-[length:8px_8px]',
            )}
            style={c !== 'transparent' ? { background: c } : undefined}
          />
        ))}
      </div>
      <Row label="GIF duration (s)">
        <NumberInput value={page.duration / 1000} step={0.1} min={0.1} max={20} onChange={(v) => onChange({ duration: Math.round(v * 1000) })} />
      </Row>
    </div>
  );
}

function GifDialog({ open, onClose, doc, images }: { open: boolean; onClose: () => void; doc: EditorDoc; images: ImageCache }) {
  const [maxSide, setMaxSide] = useState(720);
  const [fps, setFps] = useState(15);
  const [loop, setLoop] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<{ blob: Blob; url: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) {
      setResult((r) => {
        if (r) URL.revokeObjectURL(r.url);
        return null;
      });
      setProgress(null);
    }
  }, [open]);

  const animatedLayers = doc.pages.reduce((n, p) => n + p.layers.filter((l) => l.animation !== 'none').length, 0);
  const total = doc.pages.reduce((s, p) => s + p.duration, 0);

  const run = async () => {
    setProgress(0);
    try {
      const blob = await exportGif(doc, images, { maxSide, fps, loop }, setProgress);
      setResult({ blob, url: URL.createObjectURL(blob) });
    } catch (err) {
      toast.error(errorText(err, 'GIF export failed.'));
    } finally {
      setProgress(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Export GIF"
      description={`${doc.pages.length} page${doc.pages.length > 1 ? 's' : ''} · ${(total / 1000).toFixed(1)}s · ${animatedLayers} animated layer${animatedLayers === 1 ? '' : 's'}`}
      footer={
        result ? (
          <>
            <Button variant="ghost" onClick={() => setResult(null)}>
              Back
            </Button>
            <Button onClick={() => downloadBlob(result.blob, `animation-${Date.now()}.gif`)}>Download</Button>
            <Button
              variant="primary"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await saveToLibrary(result.blob, `animation-${Date.now()}.gif`);
                  toast.success('GIF saved to your library');
                  onClose();
                } catch (err) {
                  toast.error(errorText(err, 'Could not save the GIF.'));
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? <Spinner /> : null}
              Save to library
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={run} disabled={progress !== null}>
              {progress !== null ? `Rendering ${Math.round(progress * 100)}%` : 'Create GIF'}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="flex flex-col items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={result.url} alt="GIF preview" className="max-h-[50vh] rounded-[10px] border border-border" />
          <p className="text-xs text-muted">{(result.blob.size / 1024 / 1024).toFixed(2)} MB</p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-[13px] text-muted">
            Each page is a frame shown for its duration. Layers with a GIF animation (set in the layer panel) animate in during their page.
          </p>
          <Row label="Size (longest side)">
            <select className={cn(inputCls, 'w-40')} value={maxSide} onChange={(e) => setMaxSide(Number(e.target.value))}>
              <option value={480}>480 px · small</option>
              <option value={720}>720 px · balanced</option>
              <option value={1080}>1080 px · large</option>
            </select>
          </Row>
          <Row label="Frame rate">
            <select className={cn(inputCls, 'w-40')} value={fps} onChange={(e) => setFps(Number(e.target.value))}>
              <option value={10}>10 fps</option>
              <option value={15}>15 fps</option>
              <option value={24}>24 fps</option>
            </select>
          </Row>
          <span className="flex items-center gap-2 text-[13px] text-muted">
            <Switch checked={loop} onChange={setLoop} label="Loop" /> Loop forever
          </span>
          {progress !== null && (
            <div className="h-2 overflow-hidden rounded-full bg-surface-muted">
              <div className="h-full bg-accent transition-all" style={{ width: `${progress * 100}%` }} />
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
