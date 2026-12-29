import { describe, expect, it, vi } from 'vitest';

// captionScript imports the API client for transcription; these tests never call it.
vi.mock('@/services/api', () => ({ default: {} }));

const { alignScript, captionsIn } = await import('../captionScript');
const { FORMATS, mediaClip, newProject } = await import('../model');

const spoken = [
  { start: 0.0, end: 0.4, text: 'hello' },
  { start: 0.5, end: 0.9, text: 'every' },
  { start: 1.0, end: 1.3, text: 'one' },
  { start: 1.4, end: 1.8, text: 'welcome' },
  { start: 1.9, end: 2.1, text: 'to' },
  { start: 2.2, end: 2.6, text: 'sue' },
  { start: 2.7, end: 3.0, text: 'sify' },
];

describe('alignScript', () => {
  it('keeps the script’s words and spelling, timed from the speech', () => {
    const words = alignScript(spoken, 'Hello everyone, welcome to Soocify!');
    expect(words.map((w) => w.text)).toEqual(['Hello', 'everyone,', 'welcome', 'to', 'Soocify!']);
    expect(words[0].start).toBeCloseTo(0);
    expect(words[words.length - 1].end).toBeCloseTo(3.0);
    for (let i = 1; i < words.length; i++) expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].start);
  });

  it('returns nothing for an empty script or no speech', () => {
    expect(alignScript(spoken, '   ')).toEqual([]);
    expect(alignScript([], 'hello')).toEqual([]);
  });
});

describe('captionsIn', () => {
  it('groups words into captions on a Captions track, respecting cuts', () => {
    const p = newProject(FORMATS[0]);
    const v1 = p.tracks.find((t) => t.name === 'V1')!;
    const media = { id: 'm1', url: 'x', name: 'x', kind: 'video' as const, duration: 3, width: 1, height: 1 };
    const clip = { ...mediaClip(media, v1.id, 0), in: 1.0 }; // first second cut away
    const out = captionsIn({ ...p, media: { m1: media }, clips: [clip] }, 'm1', spoken, 3);
    const captions = out.clips.filter((c) => c.caption);
    expect(out.tracks.some((t) => t.name === 'Captions')).toBe(true);
    expect(captions.map((c) => c.text?.content).join(' ')).toBe('one welcome to sue sify');
    expect(captions[0].start).toBeCloseTo(0); // "one" was at 1.0 s in the source
  });
});
