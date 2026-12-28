/**
 * The editor's AI assistant: ask in words, and the server's model answers with
 * actions from a fixed list (see video-assistant.service.ts), which are applied here
 * as ordinary edits.
 *
 * Every action that only changes the project is applied in one update, so a request
 * is one undo step. Actions that need the server (cleaning up sound, transcribing for
 * captions) follow, one step each.
 */
import api from '@/services/api';
import { captionsIn, transcribeMedia } from './captionScript';
import { LOOKS, autoEnhance, framePixels, full } from './colour';
import { frameSourceFor } from './ColourControls';
import { Adjust, Clip, MediaRef, Project, TEXT_PRESETS, clipEnd, clipLength, cloneClips, linkedIds, projectDuration, textClip, uid } from './model';
import { addAdjustmentIn, cutSourceRangesIn, removeIn, separateAudioIn, soundOf, splitIn } from './ops';
import type { ProjectApi } from './useProject';

export type AssistantAction = { type: string } & Record<string, any>;

export const SUGGESTIONS = [
  'Make it warmer and brighter',
  'Cut the first 2 seconds',
  'Remove the background noise',
  'Add captions',
  'Speed it up 1.5×',
  'Fill the frame',
  'Fade in and out',
  'Add the title “New drop”',
];

/** What the model is told about the editor: the selected clip and the timeline around it. */
export function assistantContext(p: Project, targetId: string | null, time: number) {
  const c = targetId ? p.clips.find((x) => x.id === targetId) : undefined;
  const media = c?.mediaId ? p.media[c.mediaId] : undefined;
  const sound = c && c.kind === 'video' ? soundOf(p, c) : undefined;
  return {
    format: `${p.width}x${p.height}`,
    video_duration: Number(projectDuration(p).toFixed(2)),
    playhead: Number(time.toFixed(2)),
    clips_on_timeline: p.clips.length,
    has_captions: p.clips.some((x) => x.caption),
    selected: c
      ? {
          kind: c.kind,
          name: c.kind === 'adjustment' ? c.label : c.text?.content || media?.name,
          duration: Number(clipLength(c).toFixed(2)),
          starts_at_on_timeline: Number(c.start.toFixed(2)),
          playhead_in_clip: time >= c.start && time < clipEnd(c) ? Number((time - c.start).toFixed(2)) : null,
          speed: c.speed,
          volume: sound ? sound.volume : c.volume,
          muted: sound ? sound.muted : c.muted,
          sound_on_own_track: !!sound,
          fit: c.fit,
          colour: c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment' ? full(c.adjust) : undefined,
          fade: { in: c.fadeIn, out: c.fadeOut },
        }
      : null,
  };
}

export interface RunResult {
  done: string[];
  failed: string[];
  /** Undo steps the run made. */
  steps: number;
  /** Clips to select afterwards. */
  select?: string[];
}

const LABELS: Record<string, (a: AssistantAction) => string> = {
  colour: () => 'Adjusted colour',
  look: (a) => `Applied the ${LOOKS.find((l) => l.id === a.look)?.label || a.look} look`,
  auto_enhance: () => 'Auto-enhanced colour',
  cut: (a) => `Cut ${Number(a.from).toFixed(1)}–${Number(a.to).toFixed(1)} s`,
  split: (a) => `Split at ${Number(a.at).toFixed(1)} s`,
  speed: (a) => `Speed ${a.speed}×`,
  volume: (a) => `Volume ${Math.round(a.volume * 100)}%`,
  mute: (a) => (a.muted ? 'Muted' : 'Unmuted'),
  fade: () => 'Added fades',
  frame: () => 'Reframed',
  clean_audio: (a) => (a.mode === 'voice' ? 'Isolated the voice' : 'Reduced background noise'),
  separate_audio: () => 'Separated the sound',
  captions: () => 'Added captions',
  text: (a) => `Added text “${a.text}”`,
  adjustment_layer: () => 'Added an adjustment layer',
  duplicate: () => 'Duplicated the clip',
  delete: () => 'Deleted the clip',
};
export const describeAction = (a: AssistantAction) => (LABELS[a.type] || (() => a.type))(a);

/** Apply the model's actions to the project. */
export async function runActions(projectApi: ProjectApi, actions: AssistantAction[], targetId: string | null, time: number): Promise<RunResult> {
  const result: RunResult = { done: [], failed: [], steps: 0 };
  let p = projectApi.project;
  let tid = targetId;
  const target = () => (tid ? p.clips.find((c) => c.id === tid) : undefined);
  const visual = (c?: Clip) => !!c && (c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment');
  const fail = (a: AssistantAction, why: string) => result.failed.push(`${describeAction(a)}: ${why}`);
  const later: { action: AssistantAction; run: () => Promise<boolean> }[] = [];

  // Colour without a clip selected goes on an adjustment layer over the whole video.
  const colourTo = (a: AssistantAction, adjust: Partial<Adjust>, label: string) => {
    const c = target();
    if (visual(c)) {
      p = { ...p, clips: p.clips.map((x) => (x.id === c!.id ? { ...x, adjust: { ...full(x.adjust), ...adjust } } : x)) };
      return true;
    }
    if (!c) {
      const r = addAdjustmentIn(p, 0, Math.max(1, projectDuration(p)), full(adjust), label);
      p = r.project;
      result.select = [r.id];
      return true;
    }
    fail(a, 'colour applies to video, images or adjustment layers');
    return false;
  };

  /** The clip that carries the sound: the separated sound clip if there is one. */
  const soundTarget = (c: Clip) => (c.kind === 'video' ? soundOf(p, c) || c : c);

  // Auto enhance reads a frame first.
  let enhanced: Adjust | null = null;
  if (actions.some((a) => a.type === 'auto_enhance')) {
    const src = frameSourceFor(p, target() || null, time);
    if (src) enhanced = await autoEnhance(await framePixels(src.url, src.kind, src.at));
  }

  // Several cuts are given in the clip's original times: apply them together.
  const cuts = actions.filter((a) => a.type === 'cut');
  let cutsDone = false;

  for (const a of actions) {
    const c = target();
    const needClip = !['text', 'adjustment_layer', 'captions', 'colour', 'look', 'auto_enhance'].includes(a.type);
    if (needClip && !c) {
      fail(a, 'select a clip first');
      continue;
    }
    switch (a.type) {
      case 'colour': {
        const { type: _t, ...adjust } = a;
        if (colourTo(a, adjust, 'AI colour')) result.done.push(describeAction(a));
        break;
      }
      case 'look': {
        const look = LOOKS.find((l) => l.id === a.look);
        if (look && colourTo(a, look.adjust, look.label)) result.done.push(describeAction(a));
        break;
      }
      case 'auto_enhance':
        if (!enhanced) fail(a, 'no video or image under the playhead to read');
        else if (colourTo(a, enhanced, 'Auto enhance')) result.done.push(describeAction(a));
        break;
      case 'cut': {
        if (cutsDone) break;
        cutsDone = true;
        const clip = c!;
        const len = clipLength(clip);
        const ranges = cuts
          .map((x) => ({ from: Math.max(0, Number(x.from)), to: Math.min(len, Number(x.to)) }))
          .filter((r) => r.to - r.from > 0.02)
          .map((r) => ({ start: clip.in + r.from * clip.speed, end: clip.in + r.to * clip.speed }));
        if (!ranges.length) {
          fail(a, 'that part is outside the clip');
          break;
        }
        if (ranges.some((r) => r.start <= clip.in + 0.04) && ranges.some((r) => r.end >= clip.out - 0.04) && ranges.length === 1) {
          fail(a, 'that would remove the whole clip');
          break;
        }
        p = cutSourceRangesIn(p, clip.id, ranges);
        if (!p.clips.some((x) => x.id === clip.id)) tid = null;
        cuts.forEach((x) => result.done.push(describeAction(x)));
        break;
      }
      case 'split': {
        const r = splitIn(p, c!.start + Number(a.at), [c!.id]);
        if (r.created.length) {
          p = r.project;
          result.done.push(describeAction(a));
        } else fail(a, 'that time is outside the clip');
        break;
      }
      case 'speed': {
        const ids = linkedIds(p.clips, [c!.id]);
        p = { ...p, clips: p.clips.map((x) => (ids.includes(x.id) && x.mediaId === c!.mediaId && (x.kind === 'video' || x.kind === 'audio') ? { ...x, speed: a.speed } : x)) };
        if (c!.kind === 'video' || c!.kind === 'audio') result.done.push(describeAction(a));
        else fail(a, 'only video and audio clips have a speed');
        break;
      }
      case 'volume':
      case 'mute': {
        if (c!.kind !== 'video' && c!.kind !== 'audio') {
          fail(a, 'this clip has no sound');
          break;
        }
        const s = soundTarget(c!);
        const patch = a.type === 'volume' ? { volume: a.volume, muted: false } : { muted: !!a.muted };
        p = { ...p, clips: p.clips.map((x) => (x.id === s.id ? { ...x, ...patch } : x)) };
        result.done.push(describeAction(a));
        break;
      }
      case 'fade': {
        const ids = linkedIds(p.clips, [c!.id]);
        const half = clipLength(c!) / 2;
        p = {
          ...p,
          clips: p.clips.map((x) =>
            ids.includes(x.id)
              ? { ...x, fadeIn: a.in !== undefined ? Math.min(half, a.in) : x.fadeIn, fadeOut: a.out !== undefined ? Math.min(half, a.out) : x.fadeOut }
              : x,
          ),
        };
        result.done.push(describeAction(a));
        break;
      }
      case 'frame': {
        if (c!.kind === 'audio' || c!.kind === 'adjustment') {
          fail(a, 'this clip is not in the picture');
          break;
        }
        p = {
          ...p,
          clips: p.clips.map((x) =>
            x.id === c!.id
              ? {
                  ...x,
                  fit: a.fit ?? x.fit,
                  transform: {
                    ...x.transform,
                    ...(a.fit ? { x: 0.5, y: 0.5, scale: 1 } : {}),
                    ...(a.scale !== undefined ? { scale: a.scale } : {}),
                    ...(a.x !== undefined ? { x: a.x } : {}),
                    ...(a.y !== undefined ? { y: a.y } : {}),
                    ...(a.rotation !== undefined ? { rotation: a.rotation } : {}),
                  },
                }
              : x,
          ),
        };
        result.done.push(describeAction(a));
        break;
      }
      case 'separate_audio': {
        const r = separateAudioIn(p, c!.id);
        if (r.audioId) {
          p = r.project;
          result.done.push(describeAction(a));
        } else fail(a, c!.kind === 'video' ? 'its sound is already separate' : 'only a video has sound to separate');
        break;
      }
      case 'clean_audio': {
        if (c!.kind !== 'video' && c!.kind !== 'audio') {
          fail(a, 'this clip has no sound');
          break;
        }
        let soundId = c!.kind === 'audio' ? c!.id : soundOf(p, c!)?.id;
        if (!soundId) {
          const r = separateAudioIn(p, c!.id);
          p = r.project;
          soundId = r.audioId!;
        }
        const sound = p.clips.find((x) => x.id === soundId)!;
        const original: MediaRef | undefined = p.media[sound.originalMediaId || sound.mediaId || ''];
        if (!original) {
          fail(a, 'its media is missing');
          break;
        }
        const id = soundId;
        later.push({
          action: a,
          run: async () => {
            const res: any = await api.enhanceAudio(original.url, a.mode);
            const ref: MediaRef = {
              id: uid(),
              url: res.data.url,
              name: `${original.name} · ${a.mode === 'voice' ? 'voice' : 'clean'}`,
              kind: 'audio',
              duration: Number(res.data.duration) || original.duration,
              width: 0,
              height: 0,
            };
            projectApi.update((q) => ({
              ...q,
              media: { ...q.media, [ref.id]: ref },
              clips: q.clips.map((x) => (x.id === id ? { ...x, mediaId: ref.id, originalMediaId: x.originalMediaId || original.id } : x)),
            }));
            return true;
          },
        });
        break;
      }
      case 'captions': {
        const source = c && (c.kind === 'video' || c.kind === 'audio') ? c : p.clips.find((x) => (x.kind === 'video' || x.kind === 'audio') && x.mediaId);
        const media = source?.mediaId ? p.media[source.mediaId] : undefined;
        if (!media) {
          fail(a, 'there is no video or voice clip to transcribe');
          break;
        }
        const language = typeof a.language === 'string' ? a.language : '';
        later.push({
          action: a,
          run: async () => {
            const cached = media.words?.length && (media.wordsLang || '') === language ? media.words : null;
            const words = cached || (await transcribeMedia(media, language));
            projectApi.update((q) =>
              captionsIn({ ...q, media: { ...q.media, [media.id]: { ...q.media[media.id], words, wordsLang: language } } }, media.id, words, a.words_per_caption || 3),
            );
            return true;
          },
        });
        break;
      }
      case 'text': {
        const preset = TEXT_PRESETS.find((t) => t.id === a.preset) || TEXT_PRESETS[0];
        let tracks = p.tracks;
        let track = tracks.find((t) => t.kind === 'text' && !t.locked && t.name !== 'Captions');
        if (!track) {
          track = { id: uid(), kind: 'text', name: 'T1', muted: false, hidden: false, locked: false };
          tracks = [track, ...tracks];
        }
        const clip = textClip(track.id, a.at ?? (c ? c.start : time), preset, a.text);
        clip.out = a.duration ?? (c && !a.at ? Math.min(4, clipLength(c)) : 3);
        p = { ...p, tracks, clips: [...p.clips, clip] };
        result.select = [clip.id];
        result.done.push(describeAction(a));
        break;
      }
      case 'adjustment_layer': {
        const look = a.look ? LOOKS.find((l) => l.id === a.look) : undefined;
        const adjust = { ...(look?.adjust || {}), ...(a.colour || {}) };
        const start = c ? c.start : 0;
        const end = c ? clipEnd(c) : Math.max(1, projectDuration(p));
        const r = addAdjustmentIn(p, start, end, full(adjust), look?.label || 'AI colour');
        p = r.project;
        result.select = [r.id];
        result.done.push(describeAction(a));
        break;
      }
      case 'duplicate': {
        const ids = linkedIds(p.clips, [c!.id]);
        const source = p.clips.filter((x) => ids.includes(x.id));
        const end = Math.max(...source.map(clipEnd));
        const first = Math.min(...source.map((x) => x.start));
        const copies = cloneClips(source, end - first);
        p = { ...p, clips: [...p.clips, ...copies] };
        result.select = copies.map((x) => x.id);
        result.done.push(describeAction(a));
        break;
      }
      case 'delete':
        p = removeIn(p, [c!.id]);
        tid = null;
        result.select = [];
        result.done.push(describeAction(a));
        break;
      default:
        break;
    }
  }

  if (p !== projectApi.project) {
    const next = p;
    projectApi.update(() => next);
    result.steps++;
  }
  for (const job of later) {
    try {
      if (await job.run()) {
        result.steps++;
        result.done.push(describeAction(job.action));
      }
    } catch (err: any) {
      fail(job.action, err?.response?.data?.message || err?.message || 'failed');
    }
  }
  return result;
}
