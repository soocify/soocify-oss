'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Loading } from '@/components/ui';
import { VideoEditorApp } from '@/components/studio/video/VideoEditorApp';
import { FORMATS, Project, clampVideoDimension, loadProject, newProject, saveProject } from '@/components/studio/video/model';
import { safeExternalUrl } from '@/utils/safeUrl';

function EditorPage() {
  const params = useSearchParams();
  const router = useRouter();
  const [project, setProject] = useState<Project | null>(null);
  const id = params.get('project');
  const add = safeExternalUrl(params.get('add'));
  const addName = params.get('name') || 'Clip';
  const addMime = params.get('mime');

  useEffect(() => {
    let p = id ? loadProject(id) : null;
    if (!p) {
      const rawW = Number(params.get('width'));
      const rawH = Number(params.get('height'));
      const format =
        Number.isFinite(rawW) && Number.isFinite(rawH) && rawW > 0 && rawH > 0
          ? { width: clampVideoDimension(rawW, 1080), height: clampVideoDimension(rawH, 1080) }
          : FORMATS.find((f) => f.id === params.get('format')) || FORMATS[0];
      p = newProject(format, add ? addName.replace(/\.[a-z0-9]+$/i, '') : 'Untitled video');
      saveProject(p);
      const next = new URLSearchParams(params.toString());
      next.set('project', p.id);
      router.replace(`/media/video-editor?${next.toString()}`);
    }
    setProject(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!project) {
    return (
      <div className="p-6">
        <Loading label="Loading video editor…" />
      </div>
    );
  }
  return (
    <VideoEditorApp
      key={project.id}
      initial={project}
      addUrl={add && !project.clips.length ? { url: add, name: addName, mime: addMime || 'video/mp4' } : null}
    />
  );
}

export default function VideoEditorPage() {
  return (
    <Suspense fallback={null}>
      <EditorPage />
    </Suspense>
  );
}
