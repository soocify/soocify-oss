import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { PlatformSettingsService } from '../platform/platform-settings.service';
import { getErrorMessage } from '../../common/utils';

/** What an enhancement or a video generation produced. */
export interface MediaJobResult {
  /** URLs of the finished assets. */
  outputs: string[];
  /** The model that produced them, recorded against the generation. */
  model: string;
  /** Wall-clock seconds the provider took, for cost attribution. */
  durationSeconds: number | null;
}

/** The ways an existing asset can be improved rather than invented. */
export type EnhancementKind =
  /** More pixels, without the softness a plain resize gives. */
  | 'upscale'
  /** Remove sensor noise and compression artefacts. */
  | 'denoise'
  /** Cut the subject out and return it on transparency. */
  | 'remove_background'
  /** Relight the subject, for a shot taken in the wrong light. */
  | 'relight'
  /** Extend the frame outward so one shot fits a taller or wider format. */
  | 'outpaint';

export interface EnhanceRequest {
  imageUrl: string;
  kind: EnhancementKind;
  /** For upscale: 2 or 4. */
  scale?: number;
  /** For outpaint: the aspect to extend to, e.g. '9:16'. */
  targetAspect?: string;
  /** For relight and outpaint, what the new area or lighting should look like. */
  prompt?: string;
}

export interface VideoRequest {
  prompt: string;
  /** Animate this still rather than inventing a scene. */
  imageUrl?: string;
  durationSeconds?: number;
  aspect?: string;
}

/**
 * Generating and enhancing media, through a provider that does it as a job.
 *
 * Deliberately a second service rather than more methods on `AiProviderService`.
 * That one speaks the OpenAI chat and images API, where a request returns its
 * result. These operations do not work that way: an upscale takes seconds and a
 * video clip takes minutes, so the provider accepts the work, returns an id, and
 * is polled. Forcing both shapes through one class would mean every caller
 * handling both.
 *
 * Modelled on Replicate's prediction API, which most hosted media models are
 * served behind — and, like the text provider, addressed as a base URL rather
 * than a vendor SDK so switching is a settings change.
 */
@Injectable()
export class AiMediaProviderService {
  private readonly logger = new Logger(AiMediaProviderService.name);

  /** How long to wait for a job before giving up on it. */
  private static readonly POLL_TIMEOUT_MS = 10 * 60 * 1000;

  /** Between polls. Short enough to feel prompt, long enough not to hammer. */
  private static readonly POLL_INTERVAL_MS = 2500;

  constructor(private readonly settings: PlatformSettingsService) {}

  /** DB value first, then env, then the fallback — via the settings service. */
  private async setting(key: string, fallback = ''): Promise<string> {
    return (await this.settings.getString(key, fallback)).trim();
  }

  private async baseUrl(): Promise<string> {
    const url = await this.setting(
      'AI_MEDIA_API_URL',
      'https://api.replicate.com/v1',
    );
    return url.replace(/\/+$/, '');
  }

  private async apiKey(): Promise<string> {
    return this.setting('AI_MEDIA_API_KEY');
  }

  /** Whether media generation can actually run. Reported before charging credits. */
  async isConfigured(): Promise<boolean> {
    return (await this.apiKey()).length > 0;
  }

  private async requireKey(): Promise<string> {
    const key = await this.apiKey();
    if (!key) {
      throw new ServiceUnavailableException(
        'AI media generation is not configured. Set AI_MEDIA_API_KEY to enable it.',
      );
    }
    return key;
  }

  /** Which model serves which operation, each overridable by an administrator. */
  private async modelFor(kind: EnhancementKind | 'video'): Promise<string> {
    const keys: Record<string, [string, string]> = {
      upscale: ['AI_MEDIA_MODEL_UPSCALE', 'nightmareai/real-esrgan'],
      denoise: ['AI_MEDIA_MODEL_DENOISE', 'nightmareai/real-esrgan'],
      remove_background: ['AI_MEDIA_MODEL_REMOVE_BG', 'lucataco/remove-bg'],
      relight: ['AI_MEDIA_MODEL_RELIGHT', 'zsxkib/ic-light'],
      outpaint: ['AI_MEDIA_MODEL_OUTPAINT', 'stability-ai/stable-diffusion-inpainting'],
      video: ['AI_MEDIA_MODEL_VIDEO', 'stability-ai/stable-video-diffusion'],
    };
    const [settingKey, fallback] = keys[kind] ?? ['AI_MEDIA_MODEL_UPSCALE', ''];
    return this.setting(settingKey, fallback);
  }

  /**
   * Improve an asset the user already has.
   *
   * "Amplify", in the product's language: the same shot, made to fit where it
   * needs to go. Distinct from generation because the input is theirs — which
   * matters for rights as much as for quality.
   */
  async enhanceImage(request: EnhanceRequest): Promise<MediaJobResult> {
    const model = await this.modelFor(request.kind);
    const input = this.enhancementInput(request);
    return this.runJob(model, input, `enhance:${request.kind}`);
  }

  /** Build the provider input for one kind of enhancement. */
  private enhancementInput(request: EnhanceRequest): Record<string, unknown> {
    switch (request.kind) {
      case 'upscale':
        // 2 or 4 only: the models take a discrete factor, and an arbitrary number
        // is silently rounded, which makes the result hard to explain.
        return { image: request.imageUrl, scale: request.scale === 4 ? 4 : 2 };
      case 'denoise':
        return { image: request.imageUrl, scale: 1, face_enhance: false };
      case 'remove_background':
        return { image: request.imageUrl };
      case 'relight':
        return {
          subject_image: request.imageUrl,
          prompt: request.prompt || 'natural, evenly lit, soft daylight',
        };
      case 'outpaint':
        return {
          image: request.imageUrl,
          prompt: request.prompt || 'extend the scene naturally',
          // The aspect the caller wants the frame to become. The provider reads it
          // as the output dimensions; a bare resize would crop the subject out.
          target_aspect: request.targetAspect || '9:16',
        };
      default:
        return { image: request.imageUrl };
    }
  }

  /**
   * Generate a video clip, from a prompt or from a still.
   *
   * The expensive one — priced at 50 credits in `ai-pricing.ts`, which was set
   * before any provider existed precisely so turning this on would not force a
   * pricing decision under pressure.
   */
  async generateVideo(request: VideoRequest): Promise<MediaJobResult> {
    const model = await this.modelFor('video');
    const input: Record<string, unknown> = {
      prompt: request.prompt,
      video_length: request.durationSeconds ?? 4,
      aspect_ratio: request.aspect ?? '9:16',
    };
    // Image-to-video where a still was given: animating the user's own frame is
    // both cheaper and more useful than inventing a scene.
    if (request.imageUrl) input.input_image = request.imageUrl;

    return this.runJob(model, input, 'video');
  }

  /**
   * Submit the work and wait for it.
   *
   * The provider takes the job and hands back an id; this polls until it
   * finishes. Called from a queue worker, never from a request handler — a
   * caller holding an HTTP connection for a two-minute render is exactly the
   * shape that fails on a phone.
   */
  private async runJob(
    model: string,
    input: Record<string, unknown>,
    label: string,
  ): Promise<MediaJobResult> {
    const key = await this.requireKey();
    const base = await this.baseUrl();
    const startedAt = Date.now();

    let jobUrl: string;
    try {
      const created = await axios.post(
        `${base}/predictions`,
        { model, input },
        {
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          timeout: 60000,
        },
      );

      const id = created.data?.id;
      jobUrl = created.data?.urls?.get || (id ? `${base}/predictions/${id}` : '');
      if (!jobUrl) throw new Error('The provider did not return a job to poll.');
    } catch (error) {
      this.logger.error(`[AI:media:${label}] submit failed: ${getErrorMessage(error)}`);
      throw new ServiceUnavailableException(
        `Could not start that job: ${getErrorMessage(error)}`,
      );
    }

    const deadline = startedAt + AiMediaProviderService.POLL_TIMEOUT_MS;

    while (Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, AiMediaProviderService.POLL_INTERVAL_MS),
      );

      let payload: Record<string, unknown>;
      try {
        const polled = await axios.get(jobUrl, {
          headers: { Authorization: `Bearer ${key}` },
          timeout: 30000,
        });
        payload = polled.data ?? {};
      } catch (error) {
        // A failed poll is usually transient. Keep waiting until the deadline
        // rather than discarding work the provider is still doing — and has
        // already charged for.
        this.logger.warn(`[AI:media:${label}] poll failed, retrying: ${getErrorMessage(error)}`);
        continue;
      }

      const status = String(payload.status ?? '');

      if (status === 'succeeded') {
        const outputs = this.readOutputs(payload.output);
        if (outputs.length === 0) {
          throw new ServiceUnavailableException('The job finished but produced nothing.');
        }
        return {
          outputs,
          model,
          durationSeconds: Math.round((Date.now() - startedAt) / 1000),
        };
      }

      if (status === 'failed' || status === 'canceled') {
        const detail = typeof payload.error === 'string' ? ` — ${payload.error}` : '';
        this.logger.error(`[AI:media:${label}] ${status}${detail}`);
        throw new ServiceUnavailableException(`That job ${status}${detail}`);
      }
    }

    this.logger.error(`[AI:media:${label}] timed out after ${AiMediaProviderService.POLL_TIMEOUT_MS}ms`);
    throw new ServiceUnavailableException(
      'That job took too long and was abandoned. Try a shorter clip.',
    );
  }

  /**
   * Normalise the output, which providers shape differently.
   *
   * A single URL, an array of them, or an object with a nested field, depending
   * on the model. Handling all three here keeps every caller from having to.
   */
  private readOutputs(output: unknown): string[] {
    if (typeof output === 'string') return [output];
    if (Array.isArray(output)) {
      return output.filter((item): item is string => typeof item === 'string');
    }
    if (output && typeof output === 'object') {
      const nested = (output as Record<string, unknown>).video
        ?? (output as Record<string, unknown>).image
        ?? (output as Record<string, unknown>).url;
      if (typeof nested === 'string') return [nested];
    }
    return [];
  }
}
