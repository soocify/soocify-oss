import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { PlatformSettingsService, SETTING_KEYS } from '../platform/platform-settings.service';
import { getErrorMessage } from '../../common/utils';
import { GEMINI_OPENAI_BASE, GeminiService, aspectFromSize, parseJsonObject } from './gemini.service';

/** Google Gemini, OpenAI itself, or any other API speaking OpenAI's format. */
export type AiProviderName = 'gemini' | 'openai' | 'custom';

const OPENAI_BASE = 'https://api.openai.com/v1';

/** Tokens as the provider counted them. Null when it does not report usage. */
export interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface TextGenerationResult {
  outputs: string[];
  model: string;
  usage: TokenUsage;
}

export interface ImageGenerationResult {
  outputs: string[];
  model: string;
  usage: TokenUsage;
}

/**
 * What the provider actually said.
 *
 * An OpenAI-compatible 400 carries its reason in the response body; logging
 * only the status leaves every rejection — a model that cannot see images, an
 * image URL it could not fetch, a malformed part — looking identical.
 */
function providerDetail(error: any): string {
  const data = error?.response?.data;
  if (!data) return '';
  const message = data?.error?.message ?? data?.message;
  if (typeof message === 'string') return ` — ${message}`;
  try {
    return ` — ${JSON.stringify(data).slice(0, 400)}`;
  } catch {
    return '';
  }
}

/** Reads the usage block OpenAI-compatible providers return, if present. */
function readUsage(payload: any): TokenUsage {
  const usage = payload?.usage || {};
  const num = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;

  return {
    promptTokens: num(usage.prompt_tokens ?? usage.input_tokens),
    completionTokens: num(usage.completion_tokens ?? usage.output_tokens),
    totalTokens: num(usage.total_tokens),
  };
}

/**
 * Talks to whatever speaks the OpenAI chat and images API.
 *
 * The same approach the transcription service already takes: the provider is a
 * base URL, not a vendor SDK. That covers OpenAI itself, Azure's deployment of
 * it, and any self-hosted gateway, and it means changing provider is a settings
 * change rather than a rewrite. Credentials are read from platform settings
 * first so an administrator can rotate them without a deploy, falling back to
 * environment variables.
 */
@Injectable()
export class AiProviderService {
  private readonly logger = new Logger(AiProviderService.name);

  constructor(
    private readonly settings: PlatformSettingsService,
    private readonly config: ConfigService,
    private readonly gemini: GeminiService,
  ) {}

  /**
   * Which provider is in use. Chosen in platform settings; when nothing has been
   * chosen yet, an API URL pointed at Google means Gemini, another URL a custom
   * OpenAI-compatible API, and no URL OpenAI itself.
   */
  async providerName(): Promise<AiProviderName> {
    const chosen = (await this.setting(SETTING_KEYS.AI_PROVIDER, 'AI_PROVIDER')).toLowerCase();
    if (chosen === 'gemini' || chosen === 'openai' || chosen === 'custom') return chosen;
    const url = await this.setting(SETTING_KEYS.AI_API_URL, 'AI_API_URL');
    if (url.includes('generativelanguage.googleapis.com')) return 'gemini';
    return url && !url.startsWith(OPENAI_BASE) ? 'custom' : 'openai';
  }

  private async isGemini(): Promise<boolean> {
    return (await this.providerName()) === 'gemini';
  }

  private async setting(key: string, envKey: string, fallback = ''): Promise<string> {
    const stored = await this.settings.get(key);
    return stored || this.config.get<string>(envKey) || fallback;
  }

  private async baseUrl(): Promise<string> {
    const provider = await this.providerName();
    if (provider === 'gemini') return GEMINI_OPENAI_BASE;
    // OpenAI means OpenAI: a URL left over from another provider must not apply.
    if (provider === 'openai') return OPENAI_BASE;
    const url = await this.setting(SETTING_KEYS.AI_API_URL, 'AI_API_URL', OPENAI_BASE);
    return url.replace(/\/+$/, '');
  }

  private async apiKey(): Promise<string> {
    if (await this.isGemini()) {
      return (await this.gemini.resolveKey()) || this.setting(SETTING_KEYS.AI_API_KEY, 'AI_API_KEY');
    }
    return this.setting(SETTING_KEYS.AI_API_KEY, 'AI_API_KEY');
  }

  /** Whether generation is configured at all, for the UI to ask before offering it. */
  async isConfigured(): Promise<boolean> {
    return Boolean(await this.apiKey());
  }

  async textModel(): Promise<string> {
    if (await this.isGemini()) return (await this.gemini.models()).text;
    return this.setting(SETTING_KEYS.AI_TEXT_MODEL, 'AI_TEXT_MODEL', 'gpt-4o-mini');
  }

  async imageModel(): Promise<string> {
    if (await this.isGemini()) return (await this.gemini.models()).image;
    return this.setting(SETTING_KEYS.AI_IMAGE_MODEL, 'AI_IMAGE_MODEL', 'gpt-image-1');
  }

  private async requireKey(): Promise<string> {
    const key = await this.apiKey();
    if (!key) {
      throw new ServiceUnavailableException(
        (await this.isGemini())
          ? 'AI generation is not configured yet. Set GEMINI_API_KEY in the backend .env.'
          : 'AI generation is not configured yet. Set OPENAI_API_KEY or GEMINI_API_KEY in the backend .env.',
      );
    }
    return key;
  }

  async generateText(
    systemPrompt: string,
    userPrompt: string,
    variants: number,
  ): Promise<TextGenerationResult> {
    if (await this.isGemini()) {
      await this.requireKey();
      // All variants from one request, so the prompt's input tokens are paid once
      // (GeminiService falls back to one request per variant for models that refuse).
      const result = await this.gemini.generateTexts(systemPrompt, userPrompt, variants);
      return { outputs: result.texts, model: result.model, usage: result.usage };
    }

    const key = await this.requireKey();
    const model = await this.textModel();
    const base = await this.baseUrl();

    try {
      const response = await axios.post(
        `${base}/chat/completions`,
        {
          model,
          n: Math.max(1, variants),
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        },
        { headers: { Authorization: `Bearer ${key}` }, timeout: 120000 },
      );

      const choices = response.data?.choices || [];
      const outputs = choices
        .map((choice: any) => choice?.message?.content)
        .filter((text: unknown): text is string => typeof text === 'string' && text.trim().length > 0);

      if (outputs.length === 0) {
        throw new Error('The model returned no usable text.');
      }

      return { outputs, model, usage: readUsage(response.data) };
    } catch (error) {
      this.logger.error(`[AI:text] ${getErrorMessage(error)}${providerDetail(error)}`);
      throw new ServiceUnavailableException(
        `The AI provider could not generate text: ${getErrorMessage(error)}${providerDetail(error)}`,
      );
    }
  }

  /**
   * One chat turn, with tools the model may ask to use.
   *
   * Returns the assistant message as given, rather than just its text: whether
   * it asked for a tool is the interesting part, and flattening that away is
   * how an agent turns back into a chatbot.
   */
  async chat(
    messages: any[],
    tools?: any[],
  ): Promise<{ message: any; model: string; usage: TokenUsage }> {
    const key = await this.requireKey();
    const model = await this.textModel();
    const base = await this.baseUrl();

    try {
      const response = await axios.post(
        `${base}/chat/completions`,
        {
          model,
          messages,
          ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
        },
        { headers: { Authorization: `Bearer ${key}` }, timeout: 120000 },
      );

      const message = response.data?.choices?.[0]?.message;
      if (!message) throw new Error('The model returned no message.');

      return { message, model, usage: readUsage(response.data) };
    } catch (error) {
      this.logger.error(`[AI:chat] ${getErrorMessage(error)}${providerDetail(error)}`);
      throw new ServiceUnavailableException(
        `The AI provider could not answer: ${getErrorMessage(error)}${providerDetail(error)}`,
      );
    }
  }

  /**
   * A JSON object from the text model. The prompt must describe the shape; the
   * provider is asked for JSON output, and stray fences or prose are tolerated.
   */
  async generateJson<T>(systemPrompt: string, userPrompt: string): Promise<{ value: T; model: string }> {
    const res = await this.generateMultimodalJson<T>(systemPrompt, userPrompt, []);
    return { value: res.value, model: res.model };
  }

  /**
   * Vision-capable JSON generation: passes inline images (uploaded photos or video frames)
   * natively to Gemini or via OpenAI-compatible `image_url` parts. Falls back to text-only
   * if the configured model/provider refuses image parts.
   */
  async generateMultimodalJson<T>(
    systemPrompt: string,
    userPrompt: string,
    images: Array<{ mimeType: string; dataBase64: string }> = [],
  ): Promise<{ value: T; model: string; usage: TokenUsage; usedVision: boolean }> {
    const validImages = (images || []).filter((img) => img?.mimeType && img?.dataBase64);

    if (await this.isGemini()) {
      await this.requireKey();
      try {
        const res = await this.gemini.generateMultimodalJson<T>(systemPrompt, userPrompt, validImages);
        return { ...res, usedVision: validImages.length > 0 };
      } catch (error) {
        if (validImages.length === 0) throw error;
        this.logger.warn(
          `[AI:multimodal] Gemini vision failed, retrying text-only: ${getErrorMessage(error)}`,
        );
        const res = await this.gemini.generateMultimodalJson<T>(systemPrompt, userPrompt, []);
        return { ...res, usedVision: false };
      }
    }

    const key = await this.requireKey();
    const model = await this.textModel();
    const base = await this.baseUrl();

    const callOpenAi = async (imgs: Array<{ mimeType: string; dataBase64: string }>) => {
      const userContent =
        imgs.length > 0
          ? [
              { type: 'text', text: userPrompt },
              ...imgs.map((img) => ({
                type: 'image_url',
                // Low detail: a fixed small token cost per image instead of one per
                // 512px tile. Enough to read tone and subject, which is all it is for.
                image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}`, detail: 'low' },
              })),
            ]
          : userPrompt;

      const response = await axios.post(
        `${base}/chat/completions`,
        {
          model,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
        },
        { headers: { Authorization: `Bearer ${key}` }, timeout: 180000 },
      );
      const text = response.data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('The model returned no text.');
      return {
        value: parseJsonObject<T>(text),
        model,
        usage: readUsage(response.data),
        usedVision: imgs.length > 0,
      };
    };

    try {
      return await callOpenAi(validImages);
    } catch (error) {
      if (validImages.length > 0) {
        this.logger.warn(
          `[AI:multimodal] Retrying text-only after vision error: ${getErrorMessage(error)}${providerDetail(error)}`,
        );
        try {
          return await callOpenAi([]);
        } catch (fallbackError) {
          this.logger.error(`[AI:json] ${getErrorMessage(fallbackError)}${providerDetail(fallbackError)}`);
          throw new ServiceUnavailableException(
            `The AI provider could not generate text: ${getErrorMessage(fallbackError)}${providerDetail(fallbackError)}`,
          );
        }
      }
      this.logger.error(`[AI:json] ${getErrorMessage(error)}${providerDetail(error)}`);
      throw new ServiceUnavailableException(
        `The AI provider could not generate text: ${getErrorMessage(error)}${providerDetail(error)}`,
      );
    }
  }

  /** One tiny request, so an administrator learns a key is wrong before anyone else does. */
  async testConnection(): Promise<{ ok: true; provider: AiProviderName; model: string; reply: string }> {
    const provider = await this.providerName();
    const result = await this.generateText('Reply with exactly: OK', 'Connection test.', 1);
    return { ok: true, provider, model: result.model, reply: result.outputs[0].trim().slice(0, 100) };
  }

  async generateImage(
    prompt: string,
    variants: number,
    size = '1024x1024',
  ): Promise<ImageGenerationResult> {
    if (await this.isGemini()) {
      await this.requireKey();
      // Gemini draws inline through generateContent, not an images endpoint, and
      // takes an aspect ratio rather than pixel dimensions.
      const aspect = aspectFromSize(size);
      const images = await Promise.all(
        Array.from({ length: Math.max(1, variants) }, () => this.gemini.generateImage(prompt, aspect)),
      );
      return {
        outputs: images.map((img) => `data:${img.mimeType};base64,${img.data.toString('base64')}`),
        model: images[0].model,
        usage: sumUsage(images.map((img) => img.usage)),
      };
    }

    const key = await this.requireKey();
    const model = await this.imageModel();
    const base = await this.baseUrl();

    try {
      const response = await axios.post(
        `${base}/images/generations`,
        { model, prompt, n: Math.max(1, variants), size },
        { headers: { Authorization: `Bearer ${key}` }, timeout: 180000 },
      );

      // Providers return a hosted URL or inline base64 depending on the model.
      const outputs = (response.data?.data || [])
        .map((item: any) => item?.url || (item?.b64_json ? `data:image/png;base64,${item.b64_json}` : null))
        .filter((value: unknown): value is string => typeof value === 'string');

      if (outputs.length === 0) {
        throw new Error('The model returned no image.');
      }

      return { outputs, model, usage: readUsage(response.data) };
    } catch (error) {
      this.logger.error(`[AI:image] ${getErrorMessage(error)}${providerDetail(error)}`);
      throw new ServiceUnavailableException(
        `The AI provider could not generate an image: ${getErrorMessage(error)}${providerDetail(error)}`,
      );
    }
  }

  /**
   * Video generation lives in `AiMediaProviderService`.
   *
   * Left here as a pointer rather than deleted, because this class is what a
   * caller reaches for first and a silent absence reads as an oversight. The
   * operations differ in shape, not just in model: text and images return their
   * result from the request, while a video clip is a job that is submitted and
   * polled, so it belongs to the service built around that.
   */
  async generateVideo(): Promise<never> {
    throw new ServiceUnavailableException(
      'Use AiMediaProviderService.generateVideo for video: it is a polled job, not a request.',
    );
  }
}

function sumUsage(all: TokenUsage[]): TokenUsage {
  const add = (pick: (u: TokenUsage) => number | null) => {
    const values = all.map(pick).filter((v): v is number => v != null);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  return {
    promptTokens: add((u) => u.promptTokens),
    completionTokens: add((u) => u.completionTokens),
    totalTokens: add((u) => u.totalTokens),
  };
}
