'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  FormatBold as BoldIcon,
  FormatItalic as ItalicIcon,
  FormatUnderlined as UnderlineIcon,
  FormatListBulleted as BulletListIcon,
  FormatListNumbered as NumberListIcon,
  FormatClear as ClearIcon,
  Link as LinkIcon,
  Undo as UndoIcon,
  Redo as RedoIcon,
  Code as CodeIcon,
  Visibility as VisualIcon,
  Image as ImageIcon,
  FormatQuote as QuoteIcon,
} from '@/components/icons';
import { Textarea } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { sanitizeHtml } from '@/utils/sanitizeHtml';
import { safeExternalUrl } from '@/utils/safeUrl';

/**
 * Visual WYSIWYG + HTML source editor for legal documents.
 *
 * Uses a native contentEditable surface styled with `.legal-preview` instead of
 * react-quill (which depends on the removed `ReactDOM.findDOMNode` API).
 */
export function RichTextEditor({
  value,
  onChange,
  minRows = 16,
  label,
  extended = false,
}: {
  value: string;
  onChange: (value: string) => void;
  minRows?: number;
  label?: string;
  /** Adds quote and image-by-URL buttons, for long-form writing such as blog posts. */
  extended?: boolean;
}) {
  const [mode, setMode] = useState<'visual' | 'html'>('visual');
  const editorRef = useRef<HTMLDivElement | null>(null);

  // Sync external value (tab switch, initial fetch, or switching back from HTML mode)
  // without clobbering the user's cursor while they are typing.
  useEffect(() => {
    if (mode !== 'visual') return;
    const el = editorRef.current;
    if (!el) return;
    const next = sanitizeHtml(value || '');
    if (el.innerHTML !== next) {
      el.innerHTML = next;
    }
  }, [value, mode]);

  const emitChange = () => {
    const el = editorRef.current;
    if (!el) return;
    onChange(el.innerHTML);
  };

  const exec = (command: string, commandValue?: string) => {
    editorRef.current?.focus();
    document.execCommand(command, false, commandValue);
    emitChange();
  };

  const insertLink = () => {
    const url = window.prompt('Enter URL (https://...)');
    if (!url) return;
    const safe = safeExternalUrl(url, { allowMailto: true });
    if (!safe) return;
    exec('createLink', safe);
  };

  const insertImage = () => {
    const url = window.prompt('Image URL (https://...)');
    const trimmed = url?.trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed)) return;
    const alt = window.prompt('Describe the image for screen readers (optional)') ?? '';
    const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    exec('insertHTML', `<img src="${escape(trimmed)}" alt="${escape(alt.trim())}">`);
  };

  const ToolbarButton = ({
    title,
    onClick,
    children,
  }: {
    title: string;
    onClick: () => void;
    children: React.ReactNode;
  }) => (
    <button
      type="button"
      title={title}
      aria-label={title}
      // Keep selection inside contentEditable when clicking toolbar controls.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="inline-flex h-8 min-w-8 items-center justify-center rounded-md px-2 text-xs font-semibold text-text-muted transition-colors hover:bg-surface-muted hover:text-text"
    >
      {children}
    </button>
  );

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const html = event.clipboardData.getData('text/html');
    if (!html) return;
    event.preventDefault();
    const cleaned = sanitizeHtml(html);
    document.execCommand('insertHTML', false, cleaned);
    emitChange();
  };

  return (
    <div>
      {label && <p className="mb-1.5 text-sm font-medium text-text">{label}</p>}

      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-muted/50 px-2 py-1.5">
          <div className={cn('flex flex-wrap items-center gap-0.5', mode === 'html' && 'pointer-events-none opacity-40')}>
            <ToolbarButton title="Normal paragraph" onClick={() => exec('formatBlock', 'p')}>
              P
            </ToolbarButton>
            <ToolbarButton title="Heading 2" onClick={() => exec('formatBlock', 'h2')}>
              H2
            </ToolbarButton>
            <ToolbarButton title="Heading 3" onClick={() => exec('formatBlock', 'h3')}>
              H3
            </ToolbarButton>

            <span className="mx-1 h-4 w-px bg-border" />

            <ToolbarButton title="Bold" onClick={() => exec('bold')}>
              <BoldIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>
            <ToolbarButton title="Italic" onClick={() => exec('italic')}>
              <ItalicIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>
            <ToolbarButton title="Underline" onClick={() => exec('underline')}>
              <UnderlineIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>

            <span className="mx-1 h-4 w-px bg-border" />

            <ToolbarButton title="Bullet list" onClick={() => exec('insertUnorderedList')}>
              <BulletListIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>
            <ToolbarButton title="Numbered list" onClick={() => exec('insertOrderedList')}>
              <NumberListIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>
            <ToolbarButton title="Insert link" onClick={insertLink}>
              <LinkIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>
            {extended && (
              <>
                <ToolbarButton title="Quote" onClick={() => exec('formatBlock', 'blockquote')}>
                  <QuoteIcon sx={{ fontSize: 17 }} />
                </ToolbarButton>
                <ToolbarButton title="Insert image" onClick={insertImage}>
                  <ImageIcon sx={{ fontSize: 17 }} />
                </ToolbarButton>
              </>
            )}
            <ToolbarButton title="Clear formatting" onClick={() => exec('removeFormat')}>
              <ClearIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>

            <span className="mx-1 h-4 w-px bg-border" />

            <ToolbarButton title="Undo" onClick={() => exec('undo')}>
              <UndoIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>
            <ToolbarButton title="Redo" onClick={() => exec('redo')}>
              <RedoIcon sx={{ fontSize: 17 }} />
            </ToolbarButton>
          </div>

          {/* Visual / HTML switch */}
          <div className="inline-flex rounded-lg border border-border bg-surface p-0.5">
            <button
              type="button"
              onClick={() => setMode('visual')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                mode === 'visual' ? 'bg-brand text-white' : 'text-text-muted hover:text-text',
              )}
            >
              <VisualIcon sx={{ fontSize: 14 }} />
              Visual
            </button>
            <button
              type="button"
              onClick={() => setMode('html')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                mode === 'html' ? 'bg-brand text-white' : 'text-text-muted hover:text-text',
              )}
            >
              <CodeIcon sx={{ fontSize: 14 }} />
              HTML
            </button>
          </div>
        </div>

        {mode === 'visual' ? (
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            onInput={emitChange}
            onBlur={emitChange}
            onPaste={handlePaste}
            className="legal-preview min-h-[380px] max-h-[560px] overflow-y-auto px-5 py-4 text-sm text-text focus:outline-none [&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mb-1.5 [&_h3]:mt-4 [&_h3]:text-base [&_h3]:font-semibold [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_a]:text-brand [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-4 [&_blockquote]:border-brand [&_blockquote]:pl-3 [&_blockquote]:italic [&_img]:my-2 [&_img]:max-w-full [&_img]:rounded-lg"
          />
        ) : (
          <div className="p-3">
            <Textarea
              rows={minRows}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              placeholder="<h2>Section</h2>&#10;<p>Text…</p>"
              className="font-mono text-[13px]"
            />
          </div>
        )}
      </div>
    </div>
  );
}

export default RichTextEditor;
