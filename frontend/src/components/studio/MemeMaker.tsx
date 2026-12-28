'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import toast from '@/utils/toast';
import { Button, Spinner, cn } from '@/components/ui';
import { LibraryPicker } from './LibraryPicker';
import {
  EditorDoc,
  ImageCache,
  ImageLayer,
  Layer,
  TextLayer,
  newImageLayer,
  newShapeLayer,
  newTextLayer,
  pageToBlob,
  renderPage,
  uid,
} from './editorModel';
import { downloadBlob, errorText, saveToLibrary } from './shared';

/**
 * Meme layouts. These are formats, not copyrighted template pictures: the person
 * brings their own image(s), and the layout places the text the way each format is
 * read.
 */
interface MemeLayout {
  id: string;
  name: string;
  hint: string;
  width: number;
  height: number;
  /** Image slots, in the order the person fills them. */
  slots: { label: string; x: number; y: number; w: number; h: number }[];
  /** Text boxes, with their default copy. */
  texts: { label: string; value: string; style: Partial<TextLayer> & Pick<TextLayer, 'x' | 'y' | 'w' | 'h'> }[];
  background: string;
  extras?: (doc: Pick<EditorDoc, 'width' | 'height'>) => Layer[];
}

const IMPACT: Partial<TextLayer> = {
  fontFamily: 'Impact',
  fontWeight: 900,
  uppercase: true,
  color: '#ffffff',
  strokeColor: '#000000',
  strokeWidth: 6,
  shadow: false,
  align: 'center',
  lineHeight: 1.05,
};

const CAPTION: Partial<TextLayer> = {
  fontFamily: 'Arial',
  fontWeight: 400,
  color: '#111111',
  shadow: false,
  align: 'left',
  vAlign: 'middle',
  lineHeight: 1.25,
};

const LABEL: Partial<TextLayer> = {
  fontFamily: 'Arial Black',
  fontWeight: 900,
  color: '#111111',
  shadow: false,
  align: 'center',
  vAlign: 'middle',
};

const LAYOUTS: MemeLayout[] = [
  {
    id: 'classic',
    name: 'Classic',
    hint: 'Top and bottom text over one picture',
    width: 1080,
    height: 1080,
    background: '#000000',
    slots: [{ label: 'Picture', x: 0, y: 0, w: 1080, h: 1080 }],
    texts: [
      { label: 'Top text', value: 'When the post goes viral', style: { ...IMPACT, x: 40, y: 30, w: 1000, h: 260, fontSize: 96, vAlign: 'top' } },
      { label: 'Bottom text', value: 'but it was the typo', style: { ...IMPACT, x: 40, y: 790, w: 1000, h: 260, fontSize: 96, vAlign: 'bottom' } },
    ],
  },
  {
    id: 'caption',
    name: 'Caption on top',
    hint: 'The modern format: white band with the setup above the picture',
    width: 1080,
    height: 1350,
    background: '#ffffff',
    slots: [{ label: 'Picture', x: 0, y: 330, w: 1080, h: 1020 }],
    texts: [
      { label: 'Caption', value: 'me explaining to my team why we need one more meeting', style: { ...CAPTION, x: 48, y: 24, w: 984, h: 282, fontSize: 58 } },
    ],
  },
  {
    id: 'two-row',
    name: 'Nope / Yes',
    hint: 'Two rows: reject the first idea, approve the second',
    width: 1080,
    height: 1080,
    background: '#ffffff',
    slots: [
      { label: 'Top picture', x: 0, y: 0, w: 540, h: 540 },
      { label: 'Bottom picture', x: 0, y: 540, w: 540, h: 540 },
    ],
    texts: [
      { label: 'Top text (no)', value: 'Posting manually every day', style: { ...LABEL, x: 580, y: 40, w: 460, h: 460, fontSize: 56 } },
      { label: 'Bottom text (yes)', value: 'Scheduling the whole month in Soocify', style: { ...LABEL, x: 580, y: 580, w: 460, h: 460, fontSize: 56 } },
    ],
    extras: () => [newShapeLayer({ width: 1080, height: 1080 }, 'rect', { x: 0, y: 536, w: 1080, h: 8, fill: '#111111', radius: 0, name: 'Divider' })],
  },
  {
    id: 'split',
    name: 'Expectation / Reality',
    hint: 'Two pictures side by side with a label on each',
    width: 1200,
    height: 675,
    background: '#ffffff',
    slots: [
      { label: 'Left picture', x: 0, y: 90, w: 596, h: 585 },
      { label: 'Right picture', x: 604, y: 90, w: 596, h: 585 },
    ],
    texts: [
      { label: 'Left label', value: 'Expectation', style: { ...LABEL, x: 0, y: 0, w: 600, h: 90, fontSize: 52 } },
      { label: 'Right label', value: 'Reality', style: { ...LABEL, x: 600, y: 0, w: 600, h: 90, fontSize: 52 } },
    ],
  },
  {
    id: 'pov',
    name: 'POV',
    hint: 'Bold text on a dark band over a tall picture',
    width: 1080,
    height: 1920,
    background: '#000000',
    slots: [{ label: 'Picture', x: 0, y: 0, w: 1080, h: 1920 }],
    texts: [
      {
        label: 'Text',
        value: 'POV: you finally scheduled a week of content',
        style: { fontFamily: 'Inter', fontWeight: 900, color: '#ffffff', background: 'rgba(0,0,0,0.65)', padding: 36, shadow: false, align: 'center', vAlign: 'middle', x: 60, y: 260, w: 960, h: 300, fontSize: 70, lineHeight: 1.15 },
      },
    ],
  },
  {
    id: 'four',
    name: 'Four panel',
    hint: 'A 2×2 grid with a caption on each panel',
    width: 1080,
    height: 1080,
    background: '#ffffff',
    slots: [
      { label: 'Panel 1', x: 0, y: 0, w: 536, h: 536 },
      { label: 'Panel 2', x: 544, y: 0, w: 536, h: 536 },
      { label: 'Panel 3', x: 0, y: 544, w: 536, h: 536 },
      { label: 'Panel 4', x: 544, y: 544, w: 536, h: 536 },
    ],
    texts: [
      { label: 'Panel 1', value: 'Monday', style: { ...IMPACT, x: 10, y: 420, w: 516, h: 110, fontSize: 52, strokeWidth: 4, vAlign: 'bottom' } },
      { label: 'Panel 2', value: 'Wednesday', style: { ...IMPACT, x: 554, y: 420, w: 516, h: 110, fontSize: 52, strokeWidth: 4, vAlign: 'bottom' } },
      { label: 'Panel 3', value: 'Friday', style: { ...IMPACT, x: 10, y: 964, w: 516, h: 110, fontSize: 52, strokeWidth: 4, vAlign: 'bottom' } },
      { label: 'Panel 4', value: 'Sunday night', style: { ...IMPACT, x: 554, y: 964, w: 516, h: 110, fontSize: 52, strokeWidth: 4, vAlign: 'bottom' } },
    ],
  },
];

function buildDoc(layout: MemeLayout, pictures: (string | null)[], texts: string[], sizes: Record<string, { width: number; height: number }>): EditorDoc {
  const docSize = { width: layout.width, height: layout.height };
  const layers: Layer[] = [];
  layout.slots.forEach((slot, i) => {
    const url = pictures[i];
    if (!url) {
      layers.push(newShapeLayer(docSize, 'rect', { x: slot.x, y: slot.y, w: slot.w, h: slot.h, fill: '#e5e7eb', radius: 0, name: `${slot.label} (empty)` }));
      return;
    }
    const natural = sizes[url] || { width: slot.w, height: slot.h };
    layers.push({
      ...newImageLayer(docSize, url, natural),
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
      fit: 'cover',
      name: slot.label,
    } as ImageLayer);
  });
  layers.push(...(layout.extras?.(docSize) ?? []));
  layout.texts.forEach((t, i) => {
    const value = texts[i] ?? t.value;
    if (!value.trim()) return;
    layers.push(newTextLayer(docSize, { ...t.style, text: value, name: t.label }));
  });
  return { width: layout.width, height: layout.height, pages: [{ id: uid(), background: layout.background, layers, duration: 1500 }] };
}

export function MemeMaker({ onOpenInEditor }: { onOpenInEditor: (doc: EditorDoc) => void }) {
  const [layoutId, setLayoutId] = useState(LAYOUTS[0].id);
  const layout = LAYOUTS.find((l) => l.id === layoutId)!;
  const [pictures, setPictures] = useState<(string | null)[]>([]);
  const [texts, setTexts] = useState<string[]>([]);
  const [pickSlot, setPickSlot] = useState<number | null>(null);
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  const [busy, setBusy] = useState(false);
  const images = useMemo(() => new ImageCache(), []);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    setPictures((prev) => layout.slots.map((_, i) => prev[i] ?? null));
    setTexts(layout.texts.map((t) => t.value));
  }, [layout]);

  const doc = useMemo(() => buildDoc(layout, pictures, texts, sizes), [layout, pictures, texts, sizes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => renderPage(canvas.getContext('2d')!, doc, doc.pages[0], images);
    draw();
    images.loadAll(doc).then(draw);
  }, [doc, images]);

  const setPicture = async (i: number, url: string) => {
    try {
      const img = await images.load(url);
      setSizes((s) => ({ ...s, [url]: { width: img.naturalWidth, height: img.naturalHeight } }));
    } catch {
      /* drawn as a placeholder until it loads */
    }
    setPictures((p) => p.map((v, j) => (j === i ? url : v)));
  };

  const exportMeme = async (mode: 'download' | 'library') => {
    setBusy(true);
    try {
      const blob = await pageToBlob(doc, doc.pages[0], images, 'image/jpeg');
      const name = `meme-${layout.id}-${Date.now()}.jpg`;
      if (mode === 'download') downloadBlob(blob, name);
      else {
        await saveToLibrary(blob, name, 'Memes');
        toast.success('Meme saved to your library (Memes collection)');
      }
    } catch (err) {
      toast.error(errorText(err, 'Could not export the meme.'));
    } finally {
      setBusy(false);
    }
  };

  const previewMax = 520;
  const previewScale = Math.min(previewMax / layout.width, previewMax / layout.height);

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {LAYOUTS.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => setLayoutId(l.id)}
              className={cn(
                'rounded-[12px] border bg-surface p-3 text-left transition-colors',
                l.id === layoutId ? 'border-accent ring-2 ring-accent' : 'border-border hover:border-border-strong',
              )}
            >
              <LayoutSketch layout={l} />
              <p className="mt-2 text-[13px] font-semibold text-text">{l.name}</p>
              <p className="text-[11px] leading-snug text-muted">{l.hint}</p>
            </button>
          ))}
        </div>
        <div className="flex items-center justify-center rounded-[14px] border border-border bg-surface-muted p-6">
          <canvas
            ref={canvasRef}
            width={layout.width}
            height={layout.height}
            style={{ width: layout.width * previewScale, height: layout.height * previewScale }}
            className="rounded-[6px] shadow-lg"
          />
        </div>
      </div>

      <div className="flex flex-col gap-4 rounded-[14px] border border-border bg-surface p-4">
        <div>
          <p className="text-sm font-semibold text-text">Pictures</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {layout.slots.map((slot, i) => (
              <button
                key={slot.label}
                type="button"
                onClick={() => setPickSlot(i)}
                className="group relative flex aspect-video items-center justify-center overflow-hidden rounded-[10px] border border-dashed border-border bg-surface-muted text-xs text-muted hover:border-accent hover:text-text"
              >
                {pictures[i] ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={pictures[i]!} alt="" className="absolute inset-0 h-full w-full object-cover" />
                    <span className="relative rounded bg-black/60 px-2 py-0.5 text-white opacity-0 group-hover:opacity-100">Change</span>
                  </>
                ) : (
                  <span>+ {slot.label}</span>
                )}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <p className="text-sm font-semibold text-text">Text</p>
          {layout.texts.map((t, i) => (
            <label key={t.label} className="flex flex-col gap-1 text-[13px] text-muted">
              {t.label}
              <textarea
                rows={2}
                className="resize-y rounded-[8px] border border-border bg-surface px-2.5 py-1.5 text-sm text-text outline-none focus:border-accent"
                value={texts[i] ?? ''}
                onChange={(e) => setTexts((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
              />
            </label>
          ))}
        </div>
        <div className="mt-auto flex flex-col gap-2 border-t border-border pt-4">
          <Button variant="primary" onClick={() => exportMeme('library')} disabled={busy}>
            {busy ? <Spinner /> : null}
            Save to library
          </Button>
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={() => exportMeme('download')} disabled={busy}>
              Download
            </Button>
            <Button onClick={() => onOpenInEditor(JSON.parse(JSON.stringify(doc)))}>Fine-tune in editor</Button>
          </div>
          <p className="text-[11px] text-muted">Use your own pictures or ones you have rights to. “Fine-tune” opens the meme in the image editor with every text and picture as a layer.</p>
        </div>
      </div>

      <LibraryPicker
        open={pickSlot !== null}
        kind="image"
        title={pickSlot !== null ? `Choose: ${layout.slots[pickSlot]?.label}` : undefined}
        onClose={() => setPickSlot(null)}
        onPick={(a) => pickSlot !== null && setPicture(pickSlot, a.url)}
      />
    </div>
  );
}

/** A tiny wireframe of the layout, so formats are recognisable at a glance. */
function LayoutSketch({ layout }: { layout: MemeLayout }) {
  const w = 120;
  const h = Math.round((layout.height / layout.width) * w);
  const s = w / layout.width;
  return (
    <svg width="100%" viewBox={`0 0 ${w} ${Math.min(h, 120)}`} className="max-h-24 rounded bg-surface-muted">
      <g transform={h > 120 ? `scale(${120 / h}) translate(${(w * h) / 120 / 2 - w / 2}, 0)` : undefined}>
        <rect width={w} height={h} fill={layout.background} />
        {layout.slots.map((sl, i) => (
          <rect key={i} x={sl.x * s} y={sl.y * s} width={sl.w * s} height={sl.h * s} fill="#9ca3af" opacity={0.55} />
        ))}
        {layout.texts.map((t, i) => (
          <rect
            key={i}
            x={(t.style.x + t.style.w * 0.15) * s}
            y={(t.style.y + t.style.h * 0.35) * s}
            width={t.style.w * 0.7 * s}
            height={Math.max(3, t.style.h * 0.25 * s)}
            rx={1.5}
            fill={t.style.background ? '#ffffff' : t.style.color === '#ffffff' ? '#ffffff' : '#111111'}
            stroke={t.style.color === '#ffffff' && !t.style.background ? '#111' : 'none'}
            strokeWidth={0.6}
          />
        ))}
      </g>
    </svg>
  );
}
