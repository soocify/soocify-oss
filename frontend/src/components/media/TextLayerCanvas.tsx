'use client';

import React, { useEffect, useRef, useState } from 'react';
import { TextLayer, fontFor, animationFor, ANIMATION_SECONDS } from './overlays';

interface TextLayerCanvasProps {
  layers: TextLayer[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
  /** Corner drag: vertical changes font size, horizontal changes wrap width. */
  onResize: (id: string, size: number, width: number) => void;
  /**
   * Playhead, in seconds from the start of the trimmed clip. Given for video,
   * so a layer is hidden outside its window and replays its entrance each time
   * the playhead crosses into it; omitted for stills, where every layer is
   * simply always on.
   */
  currentTime?: number;
  /** Length of the clip, so a layer with no end time knows where it stops. */
  clipSeconds?: number;
}

/**
 * The preview counterparts of the ffmpeg animations.
 *
 * Injected once rather than written into a stylesheet, because this component
 * can be rendered by pages that do not own the global CSS.
 */
const KEYFRAMES = `
@keyframes soocify-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes soocify-rise { from { opacity: 0; transform: translate(-50%, calc(-50% + 10%)) } to { opacity: 1; transform: translate(-50%, -50%) } }
@keyframes soocify-slide { from { opacity: 0; transform: translate(calc(-50% - 25%), -50%) } to { opacity: 1; transform: translate(-50%, -50%) } }
@keyframes soocify-pop { 0% { opacity: 0; transform: translate(-50%, -50%) scale(.8) } 60% { opacity: 1; transform: translate(-50%, -50%) scale(1.06) } 100% { opacity: 1; transform: translate(-50%, -50%) scale(1) } }
@keyframes soocify-drop { from { opacity: 0; transform: translate(-50%, calc(-50% - 10%)) } to { opacity: 1; transform: translate(-50%, -50%) } }
@keyframes soocify-slide-right { from { opacity: 0; transform: translate(calc(-50% + 25%), -50%) } to { opacity: 1; transform: translate(-50%, -50%) } }
@keyframes soocify-shake {
  0% { opacity: 0; transform: translate(-50%, -50%) }
  20% { opacity: 1; transform: translate(calc(-50% - 1.2%), calc(-50% + .8%)) }
  40% { transform: translate(calc(-50% + 1.2%), calc(-50% - .8%)) }
  60% { transform: translate(calc(-50% - .8%), calc(-50% + .5%)) }
  80% { transform: translate(calc(-50% + .5%), -50%) }
  100% { opacity: 1; transform: translate(-50%, -50%) }
}
`;

/**
 * The draggable preview of the text layers, sized to whatever it sits over.
 *
 * Coordinates are fractions of this box, which is the same frame the export
 * renders into — so what is dragged here is where it lands in the output.
 */
export default function TextLayerCanvas({
  layers,
  selectedId,
  onSelect,
  onMove,
  onResize,
  currentTime,
  clipSeconds,
}: TextLayerCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef<string | null>(null);
  const resizing = useRef<{
    id: string;
    startX: number;
    startY: number;
    size: number;
    width: number;
  } | null>(null);
  // Font sizes are a fraction of the frame. Container queries would express that
  // directly, but `container-type: size` detaches an element's height from its
  // contents and collapses the wrapper — so the height is measured instead.
  const [boxHeight, setBoxHeight] = useState(0);

  useEffect(() => {
    const id = 'soocify-overlay-keyframes';
    if (document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = KEYFRAMES;
    document.head.appendChild(style);
  }, []);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) =>
      setBoxHeight(entry.contentRect.height),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const positionFromEvent = (event: React.PointerEvent) => {
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
    };
  };

  return (
    <div
      ref={containerRef}
      onPointerMove={(event) => {
        const box = containerRef.current?.getBoundingClientRect();

        if (resizing.current && box) {
          const { id, startX, startY, size, width } = resizing.current;
          // Down grows the type, right widens the wrap box — the two things a
          // corner handle can mean, split by axis.
          const nextSize = size + (event.clientY - startY) / box.height;
          const nextWidth = width + ((event.clientX - startX) / box.width) * 2;
          onResize(
            id,
            Math.min(0.4, Math.max(0.02, nextSize)),
            Math.min(1, Math.max(0.1, nextWidth)),
          );
          return;
        }

        if (!dragging.current) return;
        const point = positionFromEvent(event);
        if (point) onMove(dragging.current, point.x, point.y);
      }}
      onPointerUp={() => {
        dragging.current = null;
        resizing.current = null;
      }}
      onPointerLeave={() => {
        dragging.current = null;
        resizing.current = null;
      }}
      className="pointer-events-none absolute inset-0 touch-none"
    >
      {layers.map((layer) => {
        const start = layer.start ?? 0;
        const end = layer.end ?? clipSeconds ?? Infinity;
        // A layer being edited stays visible regardless of the playhead —
        // otherwise selecting one to change its timing makes it disappear.
        const onScreen =
          currentTime === undefined ||
          selectedId === layer.id ||
          (currentTime >= start && currentTime <= end);
        const animation = animationFor(layer.animation);

        return (
        <div
          key={
            // Keyed on the window it is in, so React remounts the element each
            // time the playhead re-enters it and the CSS animation plays again
            // rather than only on first render.
            currentTime !== undefined && currentTime >= start && currentTime <= end
              ? `${layer.id}-on`
              : `${layer.id}-off`
          }
          onPointerDown={(event) => {
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            dragging.current = layer.id;
            onSelect(layer.id);
          }}
          // Every value here is per-layer state that changes as the layer is
          // dragged, resized or restyled, so it stays inline — a utility class
          // cannot carry a number that moves with the pointer.
          className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 cursor-move select-none whitespace-pre-wrap"
          style={{
            left: `${layer.x * 100}%`,
            top: `${layer.y * 100}%`,
            display: onScreen ? 'block' : 'none',
            animation: animation.css
              ? `${animation.css} ${ANIMATION_SECONDS}s ease-out both`
              : 'none',
            width: `${layer.width * 100}%`,
            padding: layer.background === 'none' ? 0 : '4px 8px',
            background: layer.background === 'none' ? 'transparent' : layer.background,
            color: layer.color,
            fontFamily: fontFor(layer.font).css,
            fontStyle: layer.italic ? 'italic' : 'normal',
            fontWeight: layer.bold ? 700 : 400,
            textShadow: [
              layer.outline && layer.background === 'none'
                ? '0 0 3px rgba(0,0,0,.9), 0 1px 2px rgba(0,0,0,.9)'
                : '',
              layer.shadow ? '3px 3px 4px rgba(0,0,0,.6)' : '',
            ]
              .filter(Boolean)
              .join(', ') || 'none',
            fontSize: `${Math.max(8, layer.size * boxHeight)}px`,
            textAlign: layer.align,
            lineHeight: 1.25,
            outline: selectedId === layer.id ? '2px dashed rgba(255,255,255,.8)' : 'none',
            outlineOffset: 2,
          }}
        >
          {layer.text}

          {selectedId === layer.id && (
            <div
              onPointerDown={(event) => {
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                resizing.current = {
                  id: layer.id,
                  startX: event.clientX,
                  startY: event.clientY,
                  size: layer.size,
                  width: layer.width,
                };
              }}
              className="absolute -bottom-2 -right-2 size-[18px] cursor-nwse-resize rounded-full border-2 border-white bg-brand shadow"
            />
          )}
        </div>
        );
      })}
    </div>
  );
}
