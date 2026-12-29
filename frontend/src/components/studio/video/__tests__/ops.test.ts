import { describe, expect, it } from 'vitest';
import { FORMATS, MediaRef, Project, clipEnd, mediaClip, newProject } from '../model';
import { addAdjustmentIn, cutSourceRangesIn, removeIn, separateAudioIn, soundOf, splitIn, trimIn } from '../ops';

const media: MediaRef = { id: 'm1', url: 'https://example.test/a.mp4', name: 'a.mp4', kind: 'video', duration: 10, width: 720, height: 1280 };

/** A project with one 10 s video clip on V1 starting at 0. */
function withVideo(): { p: Project; id: string } {
  const p = newProject(FORMATS[0]);
  const v1 = p.tracks.find((t) => t.name === 'V1')!;
  const clip = mediaClip(media, v1.id, 0);
  return { p: { ...p, media: { m1: media }, clips: [clip] }, id: clip.id };
}

describe('splitIn', () => {
  it('splits a clip at the playhead into two halves that line up', () => {
    const { p, id } = withVideo();
    const { project, created } = splitIn(p, 4, [id]);
    expect(created).toHaveLength(1);
    const left = project.clips.find((c) => c.id === id)!;
    const right = project.clips.find((c) => c.id === created[0])!;
    expect(left.out).toBeCloseTo(4);
    expect(right.in).toBeCloseTo(4);
    expect(right.start).toBeCloseTo(4);
    expect(clipEnd(right)).toBeCloseTo(10);
  });

  it('does nothing outside the clip or on a locked track', () => {
    const { p, id } = withVideo();
    expect(splitIn(p, 12, [id]).created).toHaveLength(0);
    const locked = { ...p, tracks: p.tracks.map((t) => ({ ...t, locked: true })) };
    expect(splitIn(locked, 4, [id]).created).toHaveLength(0);
  });

  it('splits a video and its separated sound together, keeping each half linked', () => {
    const { p, id } = withVideo();
    const sep = separateAudioIn(p, id);
    const { project, created } = splitIn(sep.project, 5, [id]);
    expect(created).toHaveLength(2);
    const rights = project.clips.filter((c) => created.includes(c.id));
    expect(new Set(rights.map((c) => c.link)).size).toBe(1);
    expect(rights[0].link).not.toBe(project.clips.find((c) => c.id === id)!.link);
  });
});

describe('trimIn', () => {
  it('cuts everything before the playhead and closes the gap', () => {
    const { p, id } = withVideo();
    const { project, changed } = trimIn(p, 3, 'before', [id]);
    expect(changed).toBe(true);
    const c = project.clips.find((x) => x.id === id)!;
    expect(c.in).toBeCloseTo(3);
    expect(c.start).toBe(0);
  });

  it('cuts everything after the playhead', () => {
    const { p, id } = withVideo();
    const c = trimIn(p, 6, 'after', [id]).project.clips.find((x) => x.id === id)!;
    expect(c.out).toBeCloseTo(6);
  });
});

describe('cutSourceRangesIn', () => {
  it('removes a range from the middle and moves the rest left', () => {
    const { p, id } = withVideo();
    const project = cutSourceRangesIn(p, id, [{ start: 2, end: 5 }]);
    const pieces = project.clips.sort((a, b) => a.start - b.start);
    expect(pieces).toHaveLength(2);
    expect(pieces[0].out).toBeCloseTo(2);
    expect(pieces[1].in).toBeCloseTo(5);
    expect(pieces[1].start).toBeCloseTo(2);
    expect(clipEnd(pieces[1])).toBeCloseTo(7);
  });

  it('respects speed: source seconds, not timeline seconds', () => {
    const { p, id } = withVideo();
    const fast = { ...p, clips: p.clips.map((c) => ({ ...c, speed: 2 })) };
    const project = cutSourceRangesIn(fast, id, [{ start: 0, end: 4 }]);
    const c = project.clips[0];
    expect(c.in).toBeCloseTo(4);
    expect(clipEnd(c)).toBeCloseTo(3); // 6 s of source at 2× = 3 s
  });

  it('cuts the separated sound in the same place', () => {
    const { p, id } = withVideo();
    const sep = separateAudioIn(p, id);
    const project = cutSourceRangesIn(sep.project, id, [{ start: 0, end: 1 }]);
    const video = project.clips.find((c) => c.kind === 'video')!;
    const audio = project.clips.find((c) => c.kind === 'audio')!;
    expect(video.in).toBeCloseTo(1);
    expect(audio.in).toBeCloseTo(1);
  });
});

describe('separateAudioIn and removeIn', () => {
  it('moves the sound to an audio track, mutes the video and links them', () => {
    const { p, id } = withVideo();
    const { project, audioId } = separateAudioIn(p, id);
    const video = project.clips.find((c) => c.id === id)!;
    const audio = project.clips.find((c) => c.id === audioId)!;
    expect(video.muted).toBe(true);
    expect(audio.kind).toBe('audio');
    expect(audio.link).toBe(video.link);
    expect(soundOf(project, video)?.id).toBe(audioId);
    expect(separateAudioIn(project, id).audioId).toBeNull(); // only once
  });

  it('deletes linked clips together, and ripple closes the gap', () => {
    const { p, id } = withVideo();
    const v1 = p.tracks.find((t) => t.name === 'V1')!;
    const after = mediaClip(media, v1.id, 10);
    const sep = separateAudioIn({ ...p, clips: [...p.clips, after] }, id);
    const project = removeIn(sep.project, [id], true);
    expect(project.clips.map((c) => c.id)).toEqual([after.id]);
    expect(project.clips[0].start).toBe(0);
  });
});

describe('addAdjustmentIn', () => {
  it('puts the layer on a new video track above a busy one', () => {
    const { p } = withVideo();
    const { project, id } = addAdjustmentIn(p, 0, 10, { saturation: 0 }, 'B&W');
    const layer = project.clips.find((c) => c.id === id)!;
    expect(layer.kind).toBe('adjustment');
    expect(layer.adjust.saturation).toBe(0);
    expect(project.tracks.length).toBe(p.tracks.length);
  });
});
