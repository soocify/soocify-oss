'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { PageHeader, Tabs } from '@/components/ui';
import { LibraryTab } from '@/components/studio/LibraryTab';
import { ImageEditor } from '@/components/studio/ImageEditor';
import { MemeMaker } from '@/components/studio/MemeMaker';
import { TranscriptEditor } from '@/components/studio/TranscriptEditor';
import { ScreenRecorder } from '@/components/studio/ScreenRecorder';
import { VideoStudio } from '@/components/studio/VideoStudio';
import type { EditorDoc } from '@/components/studio/editorModel';

type TabId = 'library' | 'video' | 'design' | 'meme' | 'transcript' | 'record';

const TABS: { id: TabId; label: string; icon: string; description: string }[] = [
  { id: 'library', label: 'Library', icon: '🗂️', description: 'Every file your workspace has stored, organised into collections and tags. Fonts you upload here can be used in the editor.' },
  { id: 'video', label: 'Video editor', icon: '🎬', description: 'A full video editor: multi-track timeline, edit by transcript, captions, text, music and voice-over, then export straight into a post.' },
  { id: 'design', label: 'Image editor', icon: '🎨', description: 'Layered designs and carousels with your own fonts, background removal, and GIF export.' },
  { id: 'meme', label: 'Meme maker', icon: '😂', description: 'Pick a meme format, add your picture and text, and post it.' },
  { id: 'transcript', label: 'Transcript editor', icon: '✂️', description: 'Cut a video by deleting words, filler sounds and long pauses from its transcript.' },
  { id: 'record', label: 'Screen recorder', icon: '⏺', description: 'Record your screen with your voice and a camera bubble, straight into the library.' },
];

function MediaStudio() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const initial = (params.get('tab') as TabId) || 'library';
  const [tab, setTab] = useState<TabId>(TABS.some((t) => t.id === initial) ? initial : 'library');
  const [editorDoc, setEditorDoc] = useState<EditorDoc | null>(null);
  const [editorImage, setEditorImage] = useState<string | null>(null);
  const [transcriptUrl, setTranscriptUrl] = useState<string | null>(null);
  // Tools stay mounted once opened, so switching tabs never loses work.
  const [visited, setVisited] = useState<Set<TabId>>(new Set([tab]));

  useEffect(() => {
    setVisited((v) => (v.has(tab) ? v : new Set(v).add(tab)));
    const next = new URLSearchParams(params.toString());
    next.set('tab', tab);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const current = TABS.find((t) => t.id === tab)!;

  return (
    <div className="mx-auto w-full max-w-[1500px] px-4 py-6 sm:px-6">
      <PageHeader title="Media Studio" description={current.description} />
      <div className="mb-5 overflow-x-auto">
        <Tabs
          tone="brand"
          value={tab}
          onChange={(id) => setTab(id as TabId)}
          items={TABS.map((t) => ({ id: t.id, label: t.label, icon: <span aria-hidden>{t.icon}</span> }))}
        />
      </div>

      <div className={tab === 'library' ? '' : 'hidden'}>
        {visited.has('library') && (
          <LibraryTab
            onOpenInEditor={(url) => {
              setEditorImage(url);
              setTab('design');
            }}
            onEditTranscript={(url) => {
              setTranscriptUrl(url);
              setTab('transcript');
            }}
          />
        )}
      </div>
      <div className={tab === 'video' ? '' : 'hidden'}>
        {visited.has('video') && (
          <VideoStudio />
        )}
      </div>
      <div className={tab === 'design' ? '' : 'hidden'}>
        {visited.has('design') && (
          <ImageEditor initialDoc={editorDoc} addImageUrl={editorImage} onConsumedImage={() => setEditorImage(null)} />
        )}
      </div>
      <div className={tab === 'meme' ? '' : 'hidden'}>
        {visited.has('meme') && (
          <MemeMaker
            onOpenInEditor={(doc) => {
              setEditorDoc(doc);
              setTab('design');
            }}
          />
        )}
      </div>
      <div className={tab === 'transcript' ? '' : 'hidden'}>
        {visited.has('transcript') && <TranscriptEditor initialUrl={transcriptUrl} onConsumed={() => setTranscriptUrl(null)} />}
      </div>
      <div className={tab === 'record' ? '' : 'hidden'}>
        {visited.has('record') && (
          <ScreenRecorder
            onEditTranscript={(url) => {
              setTranscriptUrl(url);
              setTab('transcript');
            }}
          />
        )}
      </div>
    </div>
  );
}

export default function MediaStudioPage() {
  return (
    <Suspense fallback={null}>
      <MediaStudio />
    </Suspense>
  );
}
