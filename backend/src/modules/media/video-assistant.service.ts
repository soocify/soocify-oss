import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

/**
 * AI help inside the video editor.
 *
 * The model never edits anything itself: it turns a request ("cut the first two
 * seconds and make it warmer") into actions from a fixed list, which the editor
 * applies as ordinary, undoable edits. Every action is checked and clamped here,
 * so a confused reply can at worst do nothing.
 */

export interface ColourLook {
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  shadows: number;
  highlights: number;
  name: string;
}

export type AssistantAction = { type: string } & Record<string, unknown>;

export interface AssistantReply {
  reply: string;
  actions: AssistantAction[];
}

const LOOK_IDS = ['none', 'vivid', 'bright', 'warm', 'cool', 'cinematic', 'moody', 'fade', 'vintage', 'bw'];
const TEXT_PRESETS = ['title', 'subtitle', 'body', 'lower', 'boxed', 'outline', 'neon', 'quote'];

const ACTIONS_GUIDE = `
Actions (times are seconds within the SELECTED clip, 0 = its first frame, unless noted):
- {"type":"colour", "brightness"?:-0.5..0.5, "contrast"?:0.5..1.8, "saturation"?:0..2, "temperature"?:-1..1 (warm +), "tint"?:-1..1 (magenta +), "shadows"?:-1..1, "highlights"?:-1..1}  absolute values; omit what should stay
- {"type":"look", "look": one of ${LOOK_IDS.join('|')}}
- {"type":"auto_enhance"}  automatic exposure/contrast/white-balance fix
- {"type":"cut", "from": s, "to": s}  remove that part of the clip and close the gap (use from=0 to cut the start, to=clip duration to cut the end)
- {"type":"split", "at": s}
- {"type":"speed", "speed": 0.25..4}
- {"type":"volume", "volume": 0..2}  1 = unchanged
- {"type":"mute", "muted": true|false}
- {"type":"fade", "in"?: 0..3, "out"?: 0..3}
- {"type":"frame", "fit"?: "cover"|"contain", "scale"?: 0.1..4, "x"?: 0..1, "y"?: 0..1, "rotation"?: -180..180}  cover fills the frame
- {"type":"clean_audio", "mode": "denoise"|"voice"}  denoise = remove background noise; voice = isolate the speaker
- {"type":"separate_audio"}  put the sound on its own audio track
- {"type":"captions", "language"?: ISO 639-1 code or "", "words_per_caption"?: 1..8}  transcribe speech into captions
- {"type":"text", "text": string, "preset"?: one of ${TEXT_PRESETS.join('|')}, "at"?: s, "duration"?: s}  "at" is seconds on the whole timeline
- {"type":"adjustment_layer", "look"?: look id, "colour"?: {colour fields}}  colour the selected clip's time range (or the whole video) with a separate layer
- {"type":"duplicate"}
- {"type":"delete"}
`;

@Injectable()
export class VideoAssistantService {
  constructor(private readonly config: ConfigService) {}

  private get apiKey(): string | undefined {
    return this.config.get<string>('OPENAI_API_KEY');
  }

  private get baseUrl(): string {
    return (this.config.get<string>('OPENAI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/$/, '');
  }

  private get modelName(): string {
    return this.config.get<string>('OPENAI_ASSISTANT_MODEL') || this.config.get<string>('OPENAI_TRANSLATE_MODEL') || 'gpt-4o-mini';
  }

  private async chat(system: string, user: string, temperature: number): Promise<Record<string, unknown>> {
    if (!this.apiKey) throw new BadRequestException('The AI editor needs OPENAI_API_KEY on the server.');
    const response = await axios.post(
      `${this.baseUrl}/chat/completions`,
      {
        model: this.modelName,
        temperature,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      },
      { headers: { Authorization: `Bearer ${this.apiKey}` }, timeout: 45_000 },
    );
    try {
      return JSON.parse(response.data?.choices?.[0]?.message?.content || '{}');
    } catch {
      throw new BadRequestException('The AI answered in a form we could not read. Try again.');
    }
  }

  /** Colour settings for a described look ("warm golden hour"). */
  async colourLook(prompt: string): Promise<ColourLook> {
    const text = prompt.trim().slice(0, 400);
    if (!text) throw new BadRequestException('Describe the look you want.');
    const raw = await this.chat(
      'You are a colourist. Turn the description of a video look into JSON with these numeric keys: ' +
        'brightness (-0.5..0.5, 0 neutral), contrast (0.5..1.8, 1 neutral), saturation (0..2, 1 neutral), ' +
        'temperature (-1..1, positive warmer), tint (-1..1, positive magenta, negative green), ' +
        'shadows (-1..1, positive lifts shadows), highlights (-1..1, positive brightens highlights), ' +
        'and name (2-3 words). Keep changes tasteful; most values should stay close to neutral.',
      text,
      0.2,
    );
    const c = this.colour(raw);
    return {
      brightness: c.brightness ?? 0,
      contrast: c.contrast ?? 1,
      saturation: c.saturation ?? 1,
      temperature: c.temperature ?? 0,
      tint: c.tint ?? 0,
      shadows: c.shadows ?? 0,
      highlights: c.highlights ?? 0,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : 'Custom look',
    };
  }

  /** Turn a request into editor actions on the selected clip. */
  async plan(instruction: string, context: unknown): Promise<AssistantReply> {
    const text = String(instruction || '').trim().slice(0, 600);
    if (!text) throw new BadRequestException('Tell the AI what to do.');
    const ctx = JSON.stringify(context ?? {}).slice(0, 4000);
    const raw = await this.chat(
      'You edit short social videos inside a timeline editor. The user asks for a change; you answer with ' +
        'JSON {"reply": one short sentence saying what you did (or a question if the request is unclear or impossible), ' +
        '"actions": [...]} using ONLY the actions below, in the order they should run. Act on the selected clip. ' +
        'If no clip is selected and the request needs one, return no actions and ask the user to select a clip. ' +
        'Never invent media. Prefer the fewest actions that do what was asked. Keep colour changes tasteful.\n' +
        ACTIONS_GUIDE,
      `Editor state: ${ctx}\n\nRequest: ${text}`,
      0.1,
    );
    const actions = (Array.isArray(raw.actions) ? raw.actions : [])
      .slice(0, 12)
      .map((a) => this.action(a))
      .filter((a): a is AssistantAction => !!a);
    const reply = typeof raw.reply === 'string' && raw.reply.trim() ? raw.reply.trim().slice(0, 300) : actions.length ? 'Done.' : 'I could not do that here.';
    return { reply, actions };
  }

  private num(v: unknown, lo: number, hi: number): number | undefined {
    const n = Number(v);
    return v === undefined || v === null || v === '' || !Number.isFinite(n) ? undefined : Math.max(lo, Math.min(hi, n));
  }

  private colour(v: unknown): Partial<Omit<ColourLook, 'name'>> {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const out: Partial<Omit<ColourLook, 'name'>> = {};
    const set = (key: keyof Omit<ColourLook, 'name'>, lo: number, hi: number) => {
      const n = this.num(o[key], lo, hi);
      if (n !== undefined) out[key] = n;
    };
    set('brightness', -0.5, 0.5);
    set('contrast', 0.5, 1.8);
    set('saturation', 0, 2);
    set('temperature', -1, 1);
    set('tint', -1, 1);
    set('shadows', -1, 1);
    set('highlights', -1, 1);
    return out;
  }

  /** One action, checked and clamped, or null when it is not one we know. */
  private action(v: unknown): AssistantAction | null {
    if (!v || typeof v !== 'object') return null;
    const a = v as Record<string, unknown>;
    const type = String(a.type || '');
    const look = typeof a.look === 'string' && LOOK_IDS.includes(a.look) ? a.look : undefined;
    const drop = <T extends Record<string, unknown>>(o: T) =>
      Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as T;
    switch (type) {
      case 'colour': {
        const c = this.colour(a);
        return Object.keys(c).length ? { type, ...c } : null;
      }
      case 'look':
        return look ? { type, look } : null;
      case 'auto_enhance':
      case 'separate_audio':
      case 'duplicate':
      case 'delete':
        return { type };
      case 'cut': {
        const from = this.num(a.from, 0, 36000);
        const to = this.num(a.to, 0, 36000);
        return from !== undefined && to !== undefined && to - from > 0.02 ? { type, from, to } : null;
      }
      case 'split': {
        const at = this.num(a.at, 0, 36000);
        return at !== undefined ? { type, at } : null;
      }
      case 'speed': {
        const speed = this.num(a.speed, 0.25, 4);
        return speed !== undefined ? { type, speed } : null;
      }
      case 'volume': {
        const volume = this.num(a.volume, 0, 2);
        return volume !== undefined ? { type, volume } : null;
      }
      case 'mute':
        return { type, muted: a.muted !== false };
      case 'fade': {
        const f = drop({ in: this.num(a.in, 0, 3), out: this.num(a.out, 0, 3) });
        return Object.keys(f).length ? { type, ...f } : null;
      }
      case 'frame': {
        const f = drop({
          fit: a.fit === 'cover' || a.fit === 'contain' ? a.fit : undefined,
          scale: this.num(a.scale, 0.1, 4),
          x: this.num(a.x, -0.5, 1.5),
          y: this.num(a.y, -0.5, 1.5),
          rotation: this.num(a.rotation, -180, 180),
        });
        return Object.keys(f).length ? { type, ...f } : null;
      }
      case 'clean_audio':
        return { type, mode: a.mode === 'voice' ? 'voice' : 'denoise' };
      case 'captions':
        return drop({
          type,
          language: typeof a.language === 'string' && /^[a-z]{0,3}$/.test(a.language) ? a.language : undefined,
          words_per_caption: this.num(a.words_per_caption, 1, 8),
        });
      case 'text': {
        const text = typeof a.text === 'string' ? a.text.trim().slice(0, 200) : '';
        if (!text) return null;
        return drop({
          type,
          text,
          preset: typeof a.preset === 'string' && TEXT_PRESETS.includes(a.preset) ? a.preset : undefined,
          at: this.num(a.at, 0, 36000),
          duration: this.num(a.duration, 0.5, 60),
        });
      }
      case 'adjustment_layer': {
        const colour = this.colour(a.colour);
        return drop({ type, look, colour: Object.keys(colour).length ? colour : undefined });
      }
      default:
        return null;
    }
  }
}
