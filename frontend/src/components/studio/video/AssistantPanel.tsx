'use client';

import React, { useEffect, useRef, useState } from 'react';
import api from '@/services/api';
import { Button, cn } from '@/components/ui';
import { errorText } from '../shared';
import { AssistantAction, SUGGESTIONS, assistantContext, runActions } from './assistant';
import { Project, clipLength } from './model';
import type { ProjectApi } from './useProject';

interface Turn {
  id: number;
  request: string;
  reply?: string;
  done: string[];
  failed: string[];
  steps: number;
  status: 'thinking' | 'working' | 'done' | 'error';
  undone?: boolean;
}

/**
 * Ask the AI to edit, in words. It works on the selected clip; with nothing selected,
 * colour goes on an adjustment layer over the whole video and text is added at the playhead.
 */
export function AssistantPanel({
  projectApi,
  selected,
  time,
  setSelected,
  focusKey,
}: {
  projectApi: ProjectApi;
  selected: string[];
  time: number;
  setSelected: (ids: string[]) => void;
  /** Changes whenever the panel should take the keyboard (the shortcut was pressed). */
  focusKey: number;
}) {
  const { project } = projectApi;
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const busy = turns.some((t) => t.status === 'thinking' || t.status === 'working');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The project right after the last run: its undo is offered only until something else changes.
  const [lastRun, setLastRun] = useState<number | null>(null);
  const [mark, setMark] = useState<{ turn: number; project: Project } | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [focusKey]);

  useEffect(() => {
    // Taken on the render after the run, when the project holds all of its edits.
    if (lastRun !== null && mark?.turn !== lastRun) setMark({ turn: lastRun, project });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRun]);

  const target = project.clips.find((c) => c.id === selected[0]) || null;
  const targetName = target
    ? target.kind === 'adjustment'
      ? target.label || 'Adjustment layer'
      : target.text?.content || (target.mediaId && project.media[target.mediaId]?.name) || target.kind
    : null;

  const patch = (id: number, p: Partial<Turn>) => setTurns((all) => all.map((t) => (t.id === id ? { ...t, ...p } : t)));

  /** Tell the person what the AI said and did, in the app, by push and by email. Never blocks the editor. */
  const report = (request: string, reply: string, done: string[], failed: string[], status: 'done' | 'error') => {
    api.videoAssistantReport({ request, reply, done, failed, status, projectId: project.id, projectName: project.name }).catch(() => undefined);
  };

  const ask = async (text: string) => {
    const request = text.trim();
    if (!request || busy) return;
    const id = Date.now();
    setInput('');
    setTurns((all) => [...all, { id, request, done: [], failed: [], steps: 0, status: 'thinking' }]);
    let reply = '';
    try {
      const res: any = await api.videoAssistant(request, assistantContext(project, target?.id || null, time));
      const data = (res.data || {}) as { reply: string; actions: AssistantAction[] };
      reply = data.reply;
      patch(id, { reply, status: data.actions?.length ? 'working' : 'done' });
      if (!data.actions?.length) {
        report(request, reply, [], [], 'done');
        return;
      }
      const result = await runActions(projectApi, data.actions, target?.id || null, time);
      patch(id, { done: result.done, failed: result.failed, steps: result.steps, status: 'done' });
      if (result.select) setSelected(result.select);
      setLastRun(id);
      report(request, reply, result.done, result.failed, 'done');
    } catch (err) {
      const message = errorText(err, 'The AI could not do that.');
      patch(id, { status: 'error', reply: message });
      report(request, reply ? `${reply} (${message})` : message, [], [], 'error');
    }
  };

  const canUndo = (t: Turn) => t.id === lastRun && t.steps > 0 && !t.undone && mark?.turn === t.id && mark.project === project;

  const undoTurn = (t: Turn) => {
    for (let i = 0; i < t.steps; i++) projectApi.undo();
    patch(t.id, { undone: true });
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="rounded-md border border-border bg-surface-muted px-2.5 py-2 text-[12px]">
        {target ? (
          <>
            <span className="text-muted">Working on </span>
            <span className="font-medium text-text">{targetName}</span>
            <span className="text-muted"> · {clipLength(target).toFixed(1)} s</span>
          </>
        ) : (
          <span className="text-muted">No clip selected. Select one on the timeline, or ask for something for the whole video (a look, a title).</span>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {!turns.length && (
          <div className="space-y-2">
            <p className="text-[12px] text-muted">Tell the AI what to change. Try:</p>
            <div className="flex flex-wrap gap-1.5">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => ask(s)}
                  className="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted hover:border-brand hover:text-text"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((t) => (
          <div key={t.id} className="space-y-1.5">
            <p className="ml-6 rounded-lg rounded-br-sm bg-brand/15 px-2.5 py-1.5 text-[12px] text-text">{t.request}</p>
            <div className={cn('mr-6 rounded-lg rounded-bl-sm border border-border px-2.5 py-1.5 text-[12px]', t.status === 'error' && 'border-danger/50')}>
              {t.status === 'thinking' && <p className="text-muted">Thinking…</p>}
              {t.reply && <p className={t.status === 'error' ? 'text-danger' : 'text-text'}>{t.reply}</p>}
              {t.status === 'working' && <p className="text-muted">Working… (cleaning sound or transcribing can take a minute)</p>}
              {!!t.done.length && (
                <ul className="mt-1 space-y-0.5 text-[11px] text-muted">
                  {t.done.map((d, i) => (
                    <li key={i}>✓ {d}</li>
                  ))}
                </ul>
              )}
              {!!t.failed.length && (
                <ul className="mt-1 space-y-0.5 text-[11px] text-warning">
                  {t.failed.map((d, i) => (
                    <li key={i}>✕ {d}</li>
                  ))}
                </ul>
              )}
              {t.undone && <p className="mt-1 text-[11px] text-muted">Undone.</p>}
              {canUndo(t) && (
                <button type="button" onClick={() => undoTurn(t)} className="mt-1 text-[11px] text-brand hover:underline">
                  Undo this
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      <form
        className="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
      >
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              ask(input);
            }
          }}
          rows={3}
          placeholder={target ? 'e.g. cut the first 2 seconds and make it warmer' : 'e.g. give the whole video a cinematic look'}
          aria-label="Ask the AI to edit"
          className="w-full resize-none rounded-md border border-border bg-surface-muted p-2 text-[12px] text-text focus:border-brand focus:outline-none"
        />
        <Button type="submit" variant="primary" fullWidth loading={busy} disabled={!input.trim()}>
          ✨ Ask AI
        </Button>
        <p className="text-[10px] text-muted">
          The AI only uses the editor&apos;s own tools, and every change can be undone. Each reply is also sent to your notifications and email.
        </p>
      </form>
    </div>
  );
}
