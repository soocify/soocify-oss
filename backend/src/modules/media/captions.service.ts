import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import axios from 'axios';
import FormData from 'form-data';
import { VideoEditorService } from './video-editor.service';
import { ModuleRef } from '@nestjs/core';
import { GeminiService } from '../ai/gemini.service';
import { getErrorMessage } from '../../common/utils';

export interface Cue {
  /** Seconds from the start of the clip. */
  start: number;
  end: number;
  text: string;
}

export interface Word {
  start: number;
  end: number;
  text: string;
}

export interface CaptionStyle {
  /**
   * Light one word at a time as it is spoken, rather than showing the phrase.
   * The look that performs on TikTok, and the reason word timings are asked for.
   */
  karaoke?: boolean;
  /** Colour the spoken word takes. Ignored unless karaoke is on. */
  highlight?: string;
  /** Points at 1080 height, scaled by ffmpeg to whatever the clip actually is. */
  size?: number;
  color?: string;
  outline?: number;
  /** 'bottom' clears the platform UI; 'middle' is the TikTok karaoke position. */
  position?: 'bottom' | 'middle';
  /** A plate behind the words, for footage too busy for an outline alone. */
  box?: boolean;
  uppercase?: boolean;
}

/**
 * Speech to captions, and captions onto video.
 *
 * The most-asked-for feature in every social tool, and the only one in the
 * editor that costs money each time it runs — so it is deliberately two steps.
 * Transcribing returns cues to be corrected; burning them in is a separate call.
 *
 * That split is not ceremony. Transcription gets names, places and prices wrong,
 * and a burned-in caption is wrong on the screen forever: there is no editing it
 * afterwards, only re-rendering from the source. Anything that goes straight
 * from audio to a finished file is a feature that produces confidently wrong
 * subtitles at scale.
 *
 * The provider is whatever speaks the OpenAI transcription API. That includes
 * OpenAI, and it includes a self-hosted whisper.cpp or faster-whisper server —
 * which is the reason the base URL is configurable rather than hardcoded. Per
 * minute of audio, self-hosting is the difference between a line item and none.
 */
@Injectable()
export class CaptionsService {
  private readonly logger = new Logger(CaptionsService.name);

  /** Long enough for a ten-minute clip, short enough that a hang is noticed. */
  private static readonly TRANSCRIBE_TIMEOUT_MS = 180_000;

  constructor(
    private readonly config: ConfigService,
    private readonly videoEditor: VideoEditorService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * The Gemini service, looked up when needed. The AI module imports this one, so
   * importing it back would be a cycle; resolving at call time avoids it.
   */
  private gemini(): GeminiService | null {
    try {
      return this.moduleRef.get(GeminiService, { strict: false });
    } catch {
      return null;
    }
  }

  /** Whether Gemini can stand in when no Whisper server is configured. */
  private async geminiReady(): Promise<boolean> {
    const gemini = this.gemini();
    return gemini ? gemini.isConfigured().catch(() => false) : false;
  }

  /** Whisper, or Gemini when it is configured. */
  async available(): Promise<boolean> {
    return this.isAvailable || (await this.geminiReady());
  }

  private get baseUrl(): string {
    return (
      this.config.get<string>('WHISPER_API_URL') || 'https://api.openai.com/v1'
    ).replace(/\/$/, '');
  }

  private get apiKey(): string | undefined {
    return this.config.get<string>('OPENAI_API_KEY') || this.config.get<string>('WHISPER_API_KEY');
  }

  private get model(): string {
    return this.config.get<string>('WHISPER_MODEL') || 'whisper-1';
  }

  /**
   * A self-hosted server usually needs no key, so the key alone cannot be the
   * test: what matters is that we know where to send the audio.
   */
  get isAvailable(): boolean {
    const selfHosted = Boolean(this.config.get<string>('WHISPER_API_URL'));
    return selfHosted || Boolean(this.apiKey);
  }

  /**
   * Transcribe a clip's audio.
   *
   * The audio is extracted and downmixed to 16 kHz mono first. That is the rate
   * Whisper works at internally, so nothing is lost — and it turns a 200 MB
   * upload into something around a megabyte a minute, which is the difference
   * between a request that completes and one that times out on a slow link.
   */
  async transcribe(
    sourceUrl: string,
    language?: string,
  ): Promise<{ cues: Cue[]; words: Word[]; language: string }> {
    const useGemini = !this.isAvailable;
    if (useGemini && !(await this.geminiReady())) {
      throw new BadRequestException(
        'Transcription is not configured. Add a Gemini API key in Platform Admin → Settings, or set OPENAI_API_KEY / WHISPER_API_URL.',
      );
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-captions-'));

    try {
      const source = await this.videoEditor.download(sourceUrl, workDir);
      const audio = path.join(workDir, 'audio.mp3');

      try {
        await this.videoEditor.runFfmpeg([
          '-i', source,
          '-vn',
          '-ac', '1',
          '-ar', '16000',
          '-b:a', '64k',
          '-y', audio,
        ]);
      } catch (error) {
        // A screen recording made without a microphone has no audio stream at all.
        if (/does not contain any stream|matches no streams/i.test(getErrorMessage(error))) {
          throw new BadRequestException(
            'This video has no sound, so there is nothing to transcribe. Record again with the microphone on.',
          );
        }
        throw error;
      }

      const stats = fs.statSync(audio);
      if (!stats.size) {
        throw new BadRequestException('That clip has no audio to caption.');
      }

      if (useGemini) return await this.transcribeWithGemini(source, workDir, sourceUrl, language);

      const form = new FormData();
      form.append('file', fs.createReadStream(audio), 'audio.mp3');
      form.append('model', this.model);
      // Segment granularity, not word: a caption is a phrase somebody reads, and
      // per-word cues have to be regrouped into phrases anyway — badly, because
      // the grouping code does not know where the sentence was going.
      form.append('response_format', 'verbose_json');
      // Both granularities: phrases are what a person corrects, words are what
      // the karaoke style needs. Asking for words alone would mean regrouping
      // them into phrases afterwards — badly, because the grouping code does
      // not know where the sentence was going.
      form.append('timestamp_granularities[]', 'segment');
      form.append('timestamp_granularities[]', 'word');
      if (language) form.append('language', language);

      const response = await axios.post(`${this.baseUrl}/audio/transcriptions`, form, {
        headers: {
          ...form.getHeaders(),
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        timeout: CaptionsService.TRANSCRIBE_TIMEOUT_MS,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
      });

      const segments: any[] = response.data?.segments || [];
      const cues = segments
        .map(segment => ({
          start: Number(segment.start) || 0,
          end: Number(segment.end) || 0,
          text: String(segment.text || '').trim(),
        }))
        .filter(cue => cue.text && cue.end > cue.start);

      const words: Word[] = (response.data?.words || [])
        .map((word: any) => ({
          start: Number(word.start) || 0,
          end: Number(word.end) || 0,
          text: String(word.word || word.text || '').trim(),
        }))
        .filter((word: Word) => word.text && word.end > word.start);

      this.logger.log(`Transcribed ${sourceUrl}: ${cues.length} cues, ${words.length} words`);

      return {
        cues,
        words,
        language: response.data?.language || language || 'unknown',
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      this.logger.error(`Transcription failed: ${getErrorMessage(error)}`);
      throw new BadRequestException(
        'That clip could not be transcribed. Check the audio, or try again in a moment.',
      );
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * Transcribe through Gemini. The audio is squeezed to 16 kHz mono at 32 kbps so it
   * fits inline in one request (about 4 KB a second: over an hour under the limit).
   */
  private async transcribeWithGemini(
    source: string,
    workDir: string,
    sourceUrl: string,
    language?: string,
  ): Promise<{ cues: Cue[]; words: Word[]; language: string }> {
    const gemini = this.gemini()!;
    const audio = path.join(workDir, 'gemini-audio.mp3');
    await this.videoEditor.runFfmpeg(['-i', source, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-y', audio]);
    const buffer = fs.readFileSync(audio);
    if (buffer.length > 18 * 1024 * 1024) {
      throw new BadRequestException('That clip is too long to transcribe in one go (about an hour at most).');
    }
    const duration = Math.max(0.1, (buffer.length * 8) / 32000);

    try {
      const result = await gemini.transcribeAudio(
        { mimeType: 'audio/mp3', dataBase64: buffer.toString('base64') },
        duration,
        language,
      );
      const words = result.words;
      // Segments are what captions show; if the model gave none, build them from words.
      const cues: Cue[] = result.segments.length ? result.segments : this.groupWords(words);
      this.logger.log(`Transcribed ${sourceUrl} with Gemini (${result.model}): ${cues.length} cues, ${words.length} words`);
      return { cues, words, language: result.language };
    } catch (error) {
      this.logger.error(`Gemini transcription failed: ${getErrorMessage(error)}`);
      throw new BadRequestException(`That clip could not be transcribed: ${getErrorMessage(error)}`);
    }
  }

  /** Words into caption-sized phrases: a sentence end, a pause, or eight words. */
  private groupWords(words: Word[]): Cue[] {
    const cues: Cue[] = [];
    let current: Word[] = [];
    const flush = () => {
      if (!current.length) return;
      cues.push({ start: current[0].start, end: current[current.length - 1].end, text: current.map((w) => w.text).join(' ') });
      current = [];
    };
    words.forEach((word, i) => {
      current.push(word);
      const next = words[i + 1];
      if (/[.!?]$/.test(word.text) || current.length >= 8 || (next && next.start - word.end > 0.7)) flush();
    });
    flush();
    return cues;
  }

  /**
   * The same timings, in another language.
   *
   * The genuinely agency-shaped version of captions: one shoot, one correction
   * pass, and a version for every market the client sells in. Timings are kept
   * rather than re-transcribed, because the words changed and the speech did not.
   */
  async translate(cues: Cue[], targetLanguage: string): Promise<Cue[]> {
    if (!this.apiKey) {
      throw new BadRequestException(
        'Translation needs OPENAI_API_KEY. A self-hosted transcription server does not provide it.',
      );
    }
    if (!cues.length) return [];

    const model = this.config.get<string>('OPENAI_TRANSLATE_MODEL') || 'gpt-4o-mini';

    const response = await axios.post(
      `${this.baseUrl}/chat/completions`,
      {
        model,
        // Zero: a caption is a translation, not a piece of writing, and the same
        // line should come back the same way every time it is run.
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You translate video captions. Return JSON {"lines": string[]} with exactly one ' +
              'translated line per input line, in the same order. Keep each line short enough ' +
              'to read on screen in the time it is shown. Leave names, handles, prices and ' +
              'URLs untranslated.',
          },
          {
            role: 'user',
            content: `Target language: ${targetLanguage}\n\n${JSON.stringify(
              cues.map(cue => cue.text),
            )}`,
          },
        ],
      },
      {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        timeout: 60_000,
      },
    );

    let lines: string[] = [];
    try {
      lines = JSON.parse(response.data?.choices?.[0]?.message?.content || '{}').lines || [];
    } catch {
      throw new BadRequestException('The translation came back in a form we could not read.');
    }

    if (lines.length !== cues.length) {
      // A mismatch means the timings no longer line up with the words, which is
      // worse than no translation: the wrong sentence over the wrong shot.
      throw new BadRequestException(
        `The translation returned ${lines.length} lines for ${cues.length} captions. Try again.`,
      );
    }

    return cues.map((cue, index) => ({ ...cue, text: lines[index] }));
  }

  /**
   * Burn captions into the picture.
   *
   * Burned in rather than shipped as a sidecar because no platform reads one on
   * an API upload, and because most of the audience watches muted — a caption
   * track nobody turns on is not a caption.
   */
  async burnIn(
    sourceUrl: string,
    cues: Cue[],
    style: CaptionStyle = {},
    words: Word[] = [],
  ): Promise<{ url: string; bytes: number }> {
    const usable = cues.filter(cue => cue.text?.trim() && cue.end > cue.start);
    if (!usable.length) {
      throw new BadRequestException('There are no captions to burn in.');
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soocify-burn-'));

    try {
      const source = await this.videoEditor.download(sourceUrl, workDir);
      const subtitles = path.join(workDir, 'captions.srt');
      const output = path.join(workDir, 'captioned.mp4');

      /*
       * Karaoke needs ASS, not SRT.
       *
       * SubRip has no concept of a word lighting up partway through a line —
       * it is timed text and nothing more. ASS carries the \k tag, which is
       * how every app that does this does it, and it needs per-word timings
       * that only the word granularity provides. Without them the style
       * quietly falls back to phrases rather than producing something wrong.
       */
      const karaoke = style.karaoke && words.length > 0;

      if (karaoke) {
        fs.writeFileSync(subtitles, this.toAss(usable, words, style), 'utf8');
      } else {
        fs.writeFileSync(subtitles, this.toSrt(usable, style.uppercase), 'utf8');
      }

      await this.videoEditor.runFfmpeg([
        '-i', source,
        // An ASS file carries its own styling, so force_style is not applied to
        // it: doing both means two sets of instructions for the same line.
        '-vf', karaoke
          ? `subtitles='${subtitles.replace(/\\/g, '/').replace(/:/g, '\\:')}'`
          : this.subtitlesFilter(subtitles, style),
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '23',
        '-pix_fmt', 'yuv420p',
        // Copied: captioning changes the picture and nothing else, and
        // re-encoding the audio for no reason costs quality twice.
        '-c:a', 'copy',
        '-movflags', '+faststart',
        '-y', output,
      ]);

      const buffer = fs.readFileSync(output);
      const url = await this.videoEditor.store(buffer, 'captioned.mp4', 'video/mp4');

      this.logger.log(`Burned ${usable.length} captions into ${sourceUrl}`);

      return { url, bytes: buffer.length };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /**
   * ASS, with each word timed to light as it is spoken.
   *
   * \k takes centiseconds, which is the unit the format was written in and not
   * one anything else uses — a value in milliseconds produces a highlight that
   * runs ten times too slow and looks like a bug in the video.
   *
   * Words are matched to a cue by falling inside its window rather than by
   * splitting the cue's text: the transcript's punctuation and the word list's
   * tokens do not always agree, and matching on time cannot mismatch.
   */
  toAss(cues: Cue[], words: Word[], style: CaptionStyle): string {
    const size = Math.round((style.size ?? 17) * 3.2);
    const primary = this.assColor(style.color || '#FFFFFF');
    const highlight = this.assColor(style.highlight || '#FFE066');
    const alignment = style.position === 'middle' ? 5 : 2;
    const border = style.box ? 3 : 1;

    const header = [
      '[Script Info]',
      'ScriptType: v4.00+',
      // The reference frame the sizes above are in. ffmpeg scales from this to
      // whatever the clip actually is, so one style works at any resolution.
      'PlayResX: 1080',
      'PlayResY: 1920',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, ' +
        'BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV',
      // SecondaryColour is what \k reveals from, so the highlight goes there.
      `Style: Karaoke,Arial,${size},${primary},${highlight},&H00000000,&H99000000,` +
        `-1,0,${border},3,0,${alignment},60,60,160`,
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ];

    const lines = cues.map(cue => {
      const inCue = words.filter(word => word.start >= cue.start - 0.05 && word.start < cue.end);
      const source = inCue.length ? inCue : [{ ...cue, text: cue.text }];

      const text = source
        .map(word => {
          const centiseconds = Math.max(1, Math.round((word.end - word.start) * 100));
          const value = style.uppercase ? word.text.toUpperCase() : word.text;
          return `{\\k${centiseconds}}${this.escapeAss(value)} `;
        })
        .join('')
        .trim();

      return `Dialogue: 0,${this.assTime(cue.start)},${this.assTime(cue.end)},Karaoke,,0,0,0,,${text}`;
    });

    return [...header, ...lines].join('\n');
  }

  private assTime(seconds: number): string {
    const clamped = Math.max(0, seconds);
    const hours = Math.floor(clamped / 3600);
    const minutes = Math.floor((clamped % 3600) / 60);
    const secs = Math.floor(clamped % 60);
    const centis = Math.round((clamped - Math.floor(clamped)) * 100);

    return (
      `${hours}:${String(minutes).padStart(2, '0')}:` +
      `${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`
    );
  }

  /** Braces and backslashes open override blocks in ASS, so they cannot pass through. */
  private escapeAss(value: string): string {
    return value.replace(/\\/g, '').replace(/[{}]/g, '').replace(/\n/g, ' ');
  }

  /** SubRip, which is the format the subtitles filter reads. */
  toSrt(cues: Cue[], uppercase = false): string {
    return cues
      .map((cue, index) => {
        const text = uppercase ? cue.text.toUpperCase() : cue.text;
        return `${index + 1}\n${this.srtTime(cue.start)} --> ${this.srtTime(cue.end)}\n${text}\n`;
      })
      .join('\n');
  }

  private srtTime(seconds: number): string {
    const clamped = Math.max(0, seconds);
    const hours = Math.floor(clamped / 3600);
    const minutes = Math.floor((clamped % 3600) / 60);
    const secs = Math.floor(clamped % 60);
    const millis = Math.round((clamped - Math.floor(clamped)) * 1000);

    return (
      `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:` +
      `${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`
    );
  }

  /**
   * The filter, with the style applied.
   *
   * force_style takes ASS colours, which are &HBBGGRR — reversed from hex, and a
   * silent wrong colour if handed one the other way round.
   */
  private subtitlesFilter(file: string, style: CaptionStyle): string {
    const size = Math.min(48, Math.max(10, style.size ?? 17));
    const outline = Math.min(6, Math.max(0, style.outline ?? 2));

    const parts = [
      `Fontsize=${size}`,
      `PrimaryColour=${this.assColor(style.color || '#FFFFFF')}`,
      `Outline=${outline}`,
      'OutlineColour=&H00000000',
      // 2 is bottom-centre, 5 is middle-centre in ASS numbering.
      `Alignment=${style.position === 'middle' ? 5 : 2}`,
      // Well clear of the platform's own caption block and buttons.
      'MarginV=90',
      'Bold=1',
    ];

    if (style.box) {
      // BorderStyle 3 draws a filled box behind the line instead of an outline.
      parts.push('BorderStyle=3', 'BackColour=&H99000000');
    }

    // The path is inside a filter argument, where : and \ are syntax.
    const escaped = file.replace(/\\/g, '/').replace(/:/g, '\\:');

    return `subtitles='${escaped}':force_style='${parts.join(',')}'`;
  }

  private assColor(hex: string): string {
    const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    const clean = match ? match[1] : 'FFFFFF';
    const r = clean.slice(0, 2);
    const g = clean.slice(2, 4);
    const b = clean.slice(4, 6);
    return `&H00${b}${g}${r}`.toUpperCase();
  }
}
