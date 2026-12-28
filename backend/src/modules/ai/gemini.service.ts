import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { PlatformSettingsService, SETTING_KEYS } from '../platform/platform-settings.service';
import { getErrorMessage } from '../../common/utils';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/** Defaults when no model is set in platform settings or the environment. */
const DEFAULT_TEXT_MODEL = 'gemini-3.8-flash';
const DEFAULT_IMAGE_MODEL = 'gemini-3.1-flash-image';

export interface GeminiImage {
  data: Buffer;
  mimeType: string;
  model: string;
  usage: GeminiUsage;
}

/** Google's own OpenAI-compatible endpoint, used for tool-calling chat. */
export const GEMINI_OPENAI_BASE = `${API_BASE}/openai`;

export interface GeminiUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

function readUsage(data: any): GeminiUsage {
  const u = data?.usageMetadata || {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    promptTokens: num(u.promptTokenCount),
    completionTokens: num(u.candidatesTokenCount),
    totalTokens: num(u.totalTokenCount),
  };
}

/** OpenAI image sizes, as the aspect ratio Gemini takes instead. */
export function aspectFromSize(size?: string): string {
  const match = /^(\d+)x(\d+)$/.exec(size || '');
  if (!match) return '1:1';
  const ratio = Number(match[1]) / Number(match[2]);
  const options: [string, number][] = [
    ['1:1', 1], ['16:9', 16 / 9], ['9:16', 9 / 16], ['4:3', 4 / 3], ['3:4', 3 / 4], ['3:2', 3 / 2], ['2:3', 2 / 3],
  ];
  return options.reduce((best, cur) => (Math.abs(cur[1] - ratio) < Math.abs(best[1] - ratio) ? cur : best))[0];
}

/** Sum token usage across calls (variants that had to be fetched one at a time). */
function addUsage(a: GeminiUsage, b: GeminiUsage): GeminiUsage {
  const add = (x: number | null, y: number | null) => (x == null && y == null ? null : (x ?? 0) + (y ?? 0));
  return {
    promptTokens: add(a.promptTokens, b.promptTokens),
    completionTokens: add(a.completionTokens, b.completionTokens),
    totalTokens: add(a.totalTokens, b.totalTokens),
  };
}

/**
 * How much the model may "think" before answering. Thinking tokens are billed as
 * output, and captions, hashtags and post JSON gain little from them.
 *   - 'low': the least the model allows.
 *   - 'default': whatever the model does unasked (kept for long-form writing).
 */
export type ThinkingEffort = 'low' | 'default';

function thinkingConfigFor(model: string, effort: ThinkingEffort): Record<string, unknown> | null {
  if (effort === 'default') return null;
  const m = model.toLowerCase();
  // Gemini 3+ takes a level; 2.5 takes a token budget (Flash may switch off, Pro
  // has a floor of 128). Anything older does not think, so nothing is sent.
  if (/gemini-(3|[4-9])/.test(m)) return { thinkingLevel: 'low' };
  if (/gemini-2\.5-flash/.test(m)) return { thinkingBudget: 0 };
  if (/gemini-2\.5-pro/.test(m)) return { thinkingBudget: 128 };
  return null;
}

/** Output caps. Generous for the task, but a runaway answer can no longer bill 16k tokens. */
const MAX_TEXT_OUTPUT_TOKENS = 2048;
const MAX_JSON_OUTPUT_TOKENS = 8192;

/** What Google said, rather than just the status code. */
function providerDetail(error: any): string {
  const message = error?.response?.data?.error?.message;
  return typeof message === 'string' ? ` — ${message}` : '';
}

/**
 * Google Gemini over its REST `generateContent` endpoint.
 *
 * Used directly by the blog writer, and by AiProviderService when Gemini is the
 * platform's AI provider. Gemini's image output arrives inline in the same call
 * rather than from an images endpoint, which is why images go through here rather
 * than through an OpenAI-shaped client. The key and models come from platform
 * settings first, then the environment, so they can be changed without a deploy.
 */
@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);

  constructor(private readonly settings: PlatformSettingsService) {}

  /**
   * Optional generationConfig fields a model has rejected, so they are not sent to it
   * again. Saving settings (thinking, candidateCount, mediaResolution) differ by model
   * and version; one refusal must not turn into a failure on every call.
   */
  private readonly unsupported = new Map<string, Set<string>>();

  async isConfigured(): Promise<boolean> {
    return Boolean(await this.resolveKey());
  }

  /**
   * The Gemini key, or the general AI key when that is pointed at Google — the
   * same key either way, so it only has to be entered once.
   */
  async resolveKey(): Promise<string> {
    const own = await this.settings.getString(SETTING_KEYS.GEMINI_API_KEY);
    if (own) return own;
    const url = await this.settings.getString(SETTING_KEYS.AI_API_URL);
    return url.includes('generativelanguage.googleapis.com')
      ? this.settings.getString(SETTING_KEYS.AI_API_KEY)
      : '';
  }

  async models() {
    return {
      text: await this.settings.getString(SETTING_KEYS.GEMINI_TEXT_MODEL, DEFAULT_TEXT_MODEL),
      image: await this.settings.getString(SETTING_KEYS.GEMINI_IMAGE_MODEL, DEFAULT_IMAGE_MODEL),
    };
  }

  async key(): Promise<string> {
    const key = await this.resolveKey();
    if (!key) {
      throw new ServiceUnavailableException(
        'Gemini is not configured. Add a Gemini API key in Platform Admin → Settings, or set GEMINI_API_KEY.',
      );
    }
    return key;
  }

  private async call(model: string, body: Record<string, unknown>, timeout: number) {
    const key = await this.key();
    const response = await axios.post(
      `${API_BASE}/models/${encodeURIComponent(model)}:generateContent`,
      body,
      { headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, timeout },
    );
    const data = response.data;
    const blocked = data?.promptFeedback?.blockReason;
    if (blocked) throw new Error(`the request was blocked (${blocked})`);
    const candidates: any[] = data?.candidates || [];
    const candidate = candidates[0];
    if (!candidate) throw new Error('the model returned no candidates');
    return { candidate, candidates, usage: readUsage(data) };
  }

  /**
   * `call`, with token-saving generationConfig fields that some models refuse.
   * Those already refused by this model are left out; on a 400 the ones the error
   * names (or, if it names none, all of them) are dropped and the call retried once.
   */
  private async callTuned(
    model: string,
    body: Record<string, any>,
    optional: Record<string, unknown>,
    timeout: number,
  ) {
    const refused = this.unsupported.get(model) ?? new Set<string>();
    const tryFields = Object.keys(optional).filter((k) => optional[k] != null && !refused.has(k));
    const withFields = (fields: string[]) => ({
      ...body,
      generationConfig: {
        ...(body.generationConfig || {}),
        ...Object.fromEntries(fields.map((k) => [k, optional[k]])),
      },
    });

    try {
      return { ...(await this.call(model, withFields(tryFields), timeout)), sent: tryFields };
    } catch (error: any) {
      if (error?.response?.status !== 400 || tryFields.length === 0) throw error;
      const message = String(error?.response?.data?.error?.message || '').toLowerCase();
      const named = tryFields.filter((k) => {
        const snake = k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
        const stem = k.replace(/(Config|Count|Resolution)$/, '').toLowerCase();
        return message.includes(k.toLowerCase()) || message.includes(snake) || message.includes(stem);
      });
      const drop = named.length > 0 ? named : tryFields;
      drop.forEach((k) => refused.add(k));
      this.unsupported.set(model, refused);
      this.logger.warn(`[Gemini] ${model} refused ${drop.join(', ')}; retrying without`);
      const kept = tryFields.filter((k) => !drop.includes(k));
      return { ...(await this.call(model, withFields(kept), timeout)), sent: kept };
    }
  }

  /**
   * Plain text from the text model, `variants` independent drafts.
   *
   * All drafts come from one request (`candidateCount`), so the prompt is paid for
   * once rather than once per draft. A model that refuses several candidates gets
   * the remaining drafts as separate requests, as before.
   */
  async generateTexts(
    systemPrompt: string,
    userPrompt: string,
    variants = 1,
    effort: ThinkingEffort = 'low',
  ): Promise<{ texts: string[]; model: string; usage: GeminiUsage }> {
    const { text: model } = await this.models();
    const want = Math.max(1, variants);
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature: 0.9 },
    };
    const optional = {
      candidateCount: want > 1 ? want : null,
      thinkingConfig: thinkingConfigFor(model, effort),
      maxOutputTokens: MAX_TEXT_OUTPUT_TOKENS,
    };

    try {
      const first = await this.callTuned(model, body, optional, 120_000);
      const texts = first.candidates.map(textOf).filter((t: string) => t.trim());
      let usage = first.usage;

      // Fewer drafts than asked (candidateCount refused or partly filtered): top up.
      const missing = want - texts.length;
      if (missing > 0) {
        const single = { ...optional, candidateCount: null };
        const more = await Promise.all(
          Array.from({ length: missing }, () => this.callTuned(model, body, single, 120_000)),
        );
        for (const r of more) {
          const t = textOf(r.candidate);
          if (t.trim()) texts.push(t);
          usage = addUsage(usage, r.usage);
        }
      }

      if (texts.length === 0) {
        throw new Error(`the model returned no text (finish reason: ${first.candidate.finishReason ?? 'unknown'})`);
      }
      return { texts, model, usage };
    } catch (error) {
      this.logger.error(`[Gemini:text] ${getErrorMessage(error)}${providerDetail(error)}`);
      throw new ServiceUnavailableException(
        `Gemini could not generate text: ${getErrorMessage(error)}${providerDetail(error)}`,
      );
    }
  }

  /** Plain text from the text model. */
  async generateText(systemPrompt: string, userPrompt: string): Promise<{ text: string; model: string; usage: GeminiUsage }> {
    const { texts, model, usage } = await this.generateTexts(systemPrompt, userPrompt, 1);
    return { text: texts[0], model, usage };
  }

  /** A JSON object from the text model. The prompt must describe the shape. */
  async generateJson<T>(systemPrompt: string, userPrompt: string): Promise<{ value: T; model: string }> {
    // Long-form (the blog writer): left to think as it normally would.
    return this.generateMultimodalJson<T>(systemPrompt, userPrompt, [], 'default');
  }

  /**
   * Speech to text with word timings, for captions and transcript editing.
   *
   * Used when no Whisper-compatible server is configured. Gemini listens to the
   * audio directly; its timings are model estimates rather than forced alignment,
   * so they are good to roughly a tenth of a second — fine for cutting words and
   * captioning, not for frame-exact work.
   */
  async transcribeAudio(
    audio: { mimeType: string; dataBase64: string },
    durationSeconds: number,
    language?: string,
  ): Promise<{
    language: string;
    segments: { start: number; end: number; text: string }[];
    words: { start: number; end: number; text: string }[];
    model: string;
    usage: GeminiUsage;
  }> {
    const { text: model } = await this.models();
    const system =
      'You are a precise transcription engine. Transcribe speech verbatim, including filler sounds ' +
      '(um, uh, erm) and false starts, exactly as spoken. Never summarise, translate or correct grammar. ' +
      'Give every word its start and end time in seconds from the start of the audio, as decimal numbers ' +
      'with two decimals. Times must increase and stay within the audio length. Group words into short ' +
      'caption segments of at most about 8 words or one sentence.';
    const user =
      `The audio is ${durationSeconds.toFixed(2)} seconds long.` +
      (language ? ` The spoken language is ${language}.` : ' Detect the spoken language.') +
      ' Reply with JSON only, shaped exactly as: {"language":"<ISO 639-1 code>","segments":[{"start":0.00,"end":1.20,' +
      '"text":"..."}],"words":[{"start":0.00,"end":0.35,"text":"..."}]}. If there is no speech, return empty arrays.';

    const { candidate, usage } = await this.callTuned(
      model,
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }, { inlineData: { mimeType: audio.mimeType, data: audio.dataBase64 } }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0,
          maxOutputTokens: 65536,
        },
      },
      { thinkingConfig: thinkingConfigFor(model, 'low') },
      300_000,
    );

    const raw = (candidate?.content?.parts || []).map((p: any) => p?.text || '').join('').trim();
    let parsed: any;
    try {
      parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {
      throw new Error('Gemini returned a transcript that was not valid JSON.');
    }
    const clean = (list: any[]) =>
      (Array.isArray(list) ? list : [])
        .map((w) => ({
          start: Math.max(0, Number(w?.start) || 0),
          end: Math.min(durationSeconds || Number.POSITIVE_INFINITY, Number(w?.end) || 0),
          text: String(w?.text ?? w?.word ?? '').trim(),
        }))
        .filter((w) => w.text && w.end > w.start)
        .sort((a, b) => a.start - b.start);

    return {
      language: String(parsed?.language || language || 'unknown'),
      segments: clean(parsed?.segments),
      words: clean(parsed?.words),
      model,
      usage,
    };
  }

  /**
   * A JSON object from the vision-capable text model, optionally inspecting inline images
   * (uploaded post images or frames extracted from an uploaded video).
   */
  async generateMultimodalJson<T>(
    systemPrompt: string,
    userPrompt: string,
    images: Array<{ mimeType: string; dataBase64: string }> = [],
    effort: ThinkingEffort = 'low',
  ): Promise<{ value: T; model: string; usage: GeminiUsage }> {
    const { text: model } = await this.models();
    const parts: any[] = [{ text: userPrompt }];
    for (const img of images) {
      if (img?.mimeType && img?.dataBase64) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.dataBase64,
          },
        });
      }
    }

    try {
      const hasImages = parts.length > 1;
      const { candidate, usage } = await this.callTuned(
        model,
        {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.8,
            maxOutputTokens: MAX_JSON_OUTPUT_TOKENS,
          },
        },
        {
          thinkingConfig: thinkingConfigFor(model, effort),
          // Images are read for tone and subject, not fine detail: low resolution
          // costs a fraction of the tokens of a full-size image.
          mediaResolution: hasImages ? 'MEDIA_RESOLUTION_LOW' : null,
        },
        180_000,
      );

      const text = textOf(candidate);
      if (!text.trim()) {
        throw new Error(`the model returned no text (finish reason: ${candidate.finishReason ?? 'unknown'})`);
      }
      return { value: parseJsonObject<T>(text), model, usage };
    } catch (error) {
      this.logger.error(`[Gemini:json] ${getErrorMessage(error)}${providerDetail(error)}`);
      throw new ServiceUnavailableException(
        `Gemini could not write the post: ${getErrorMessage(error)}${providerDetail(error)}`,
      );
    }
  }

  /** One image from the image model, as bytes. */
  async generateImage(prompt: string, aspectRatio = '16:9'): Promise<GeminiImage> {
    const { image: model } = await this.models();
    try {
      const { candidate, usage } = await this.call(
        model,
        {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            // Some image models refuse an image-only modality list, so text is allowed too.
            responseModalities: ['TEXT', 'IMAGE'],
            imageConfig: { aspectRatio },
          },
        },
        240_000,
      );

      for (const part of candidate.content?.parts || []) {
        const inline = part?.inlineData ?? part?.inline_data;
        if (inline?.data) {
          return {
            data: Buffer.from(inline.data, 'base64'),
            mimeType: inline.mimeType ?? inline.mime_type ?? 'image/png',
            model,
            usage,
          };
        }
      }
      throw new Error(`the model returned no image (finish reason: ${candidate.finishReason ?? 'unknown'})`);
    } catch (error) {
      this.logger.error(`[Gemini:image] ${getErrorMessage(error)}${providerDetail(error)}`);
      throw new ServiceUnavailableException(
        `Gemini could not create the image: ${getErrorMessage(error)}${providerDetail(error)}`,
      );
    }
  }
}

/** The answer's text; thinking models also return reasoning as parts flagged `thought`. */
function textOf(candidate: any): string {
  return (candidate?.content?.parts || [])
    .filter((part: any) => typeof part?.text === 'string' && !part.thought)
    .map((part: any) => part.text)
    .join('');
}

/** Parse a JSON object, tolerating a code fence or stray text around it. */
export function parseJsonObject<T>(text: string): T {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1)) as T;
    throw new Error('the model did not return valid JSON');
  }
}
