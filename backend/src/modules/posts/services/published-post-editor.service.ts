import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import axios, { AxiosError } from 'axios';
import { Post } from '../entities/post.entity';
import { PostPlatform } from '../entities/post-platform.entity';
import { PlatformType, PublishStatus } from '../../../common/enums';
import { PlatformAdapterFactory } from '../../social-accounts/adapters/platform-adapter.factory';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';
import { safeInstanceUrl } from '../../social-accounts/adapters/mastodon.adapter';
import { publicFetchOptions } from '../../../common/utils/public-fetch';

/** What can be changed on a post that is already live. */
export type EditableField = 'text' | 'title' | 'link';

export interface PublishedEdit {
  text?: string;
  title?: string;
  link?: string;
}

/** X lets a post be edited for this long after it goes out. */
export const X_EDIT_WINDOW_MS = 30 * 60 * 1000;

/**
 * Per platform: whether a live post can be edited through its API, what can
 * change, and why not when it cannot. From each platform's API documentation.
 */
export const EDIT_SUPPORT: Record<string, { fields: EditableField[]; reason?: string; maxText?: number }> = {
  [PlatformType.FACEBOOK]: { fields: ['text'] },
  [PlatformType.LINKEDIN]: { fields: ['text'], maxText: 3000 },
  [PlatformType.TWITTER]: { fields: ['text'], maxText: 280 },
  [PlatformType.YOUTUBE]: { fields: ['title', 'text'], maxText: 5000 },
  [PlatformType.PINTEREST]: { fields: ['title', 'text', 'link'], maxText: 800 },
  [PlatformType.GOOGLE_BUSINESS]: { fields: ['text'], maxText: 1500 },
  [PlatformType.MASTODON]: { fields: ['text'] },
  [PlatformType.INSTAGRAM]: { fields: [], reason: "Instagram's API can't change a caption once a post is live. Edit it in the Instagram app." },
  [PlatformType.THREADS]: { fields: [], reason: "Threads' API can't edit a live post. Edit it in the Threads app, or delete it and post again." },
  [PlatformType.TIKTOK]: { fields: [], reason: "TikTok's API can't edit a live post. Edit it in the TikTok app." },
  [PlatformType.BLUESKY]: { fields: [], reason: "Bluesky's API has no supported way to edit a live post. Edit it in the Bluesky app if it allows." },
  [PlatformType.WHATSAPP]: { fields: [], reason: "WhatsApp's API can't edit a message once it is sent." },
  [PlatformType.DISCORD]: { fields: ['text'], maxText: 2000 },
};

const PLATFORM_NAMES: Record<string, string> = {
  discord: 'Discord',
  facebook: 'Facebook', instagram: 'Instagram', twitter: 'X', tiktok: 'TikTok', linkedin: 'LinkedIn',
  youtube: 'YouTube', threads: 'Threads', bluesky: 'Bluesky', mastodon: 'Mastodon', pinterest: 'Pinterest',
  google_business: 'Google Business Profile', whatsapp: 'WhatsApp',
};

function apiMessage(error: unknown, platform: string): string {
  const data: any = (error as AxiosError<any>)?.response?.data;
  const message =
    data?.error?.message ||
    data?.detail ||
    data?.errors?.[0]?.message ||
    data?.message ||
    data?.error_description ||
    (typeof data?.error === 'string' ? data.error : null) ||
    (error as Error)?.message ||
    'the change was refused';
  return `${PLATFORM_NAMES[platform] || platform}: ${message}`;
}

/**
 * Editing posts after they are live, on the platforms whose APIs allow it.
 * The edit goes to the platform first; Soocify's copy changes only once the
 * platform has accepted it, so the two never disagree.
 */
@Injectable()
export class PublishedPostEditorService {
  private readonly logger = new Logger(PublishedPostEditorService.name);

  constructor(
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
    private readonly adapters: PlatformAdapterFactory,
  ) {}

  private async loadPost(postId: string, organizationId: string) {
    const post = await this.postRepository.findOne({ where: { id: postId, organizationId } as any });
    if (!post) throw new NotFoundException('Post not found');
    const platforms = await this.postPlatformRepository.find({
      where: { postId },
      relations: ['socialAccount'],
    });
    return { post, platforms };
  }

  /** Why this platform copy can or cannot be edited right now. */
  private editability(row: PostPlatform): { editable: boolean; fields: EditableField[]; reason?: string; editableUntil?: string } {
    const platform = row.socialAccount?.platform as string;
    const support = EDIT_SUPPORT[platform] || { fields: [], reason: 'Editing is not available for this platform.' };
    if (row.publishStatus !== PublishStatus.PUBLISHED || !row.platformPostId) {
      return { editable: false, fields: [], reason: 'Not live on this platform, so there is nothing to edit there.' };
    }
    if (!support.fields.length) return { editable: false, fields: [], reason: support.reason };
    if (!row.socialAccount?.isActive) {
      return { editable: false, fields: [], reason: 'This account is disconnected. Reconnect it to edit.' };
    }
    if (platform === PlatformType.TWITTER) {
      const until = new Date((row.publishedAt?.getTime() ?? 0) + X_EDIT_WINDOW_MS);
      if (Date.now() > until.getTime()) {
        return { editable: false, fields: [], reason: 'X allows edits only in the first 30 minutes after posting.' };
      }
      return { editable: true, fields: support.fields, editableUntil: until.toISOString() };
    }
    return { editable: true, fields: support.fields };
  }

  /** Every platform copy of a post, its current text, and whether it can be edited. */
  async options(postId: string, organizationId: string) {
    const { post, platforms } = await this.loadPost(postId, organizationId);
    return platforms
      .filter((row) => row.isEnabled !== false && row.socialAccount)
      .map((row) => {
        const platform = row.socialAccount.platform as string;
        const meta: any = row.analytics?.edit || {};
        return {
          postPlatformId: row.id,
          platform,
          platformName: PLATFORM_NAMES[platform] || platform,
          accountName: row.socialAccount.accountName,
          status: row.publishStatus,
          url: row.publishedUrl,
          text: row.platformSpecificContent || post.content || '',
          title: meta.title ?? post.title ?? '',
          link: meta.link ?? post.linkUrl ?? '',
          maxText: EDIT_SUPPORT[platform]?.maxText ?? null,
          lastEditedAt: meta.at ?? null,
          ...this.editability(row),
        };
      });
  }

  /** Change one platform's copy of a live post. */
  async edit(postId: string, postPlatformId: string, organizationId: string, change: PublishedEdit) {
    const { post, platforms } = await this.loadPost(postId, organizationId);
    const row = platforms.find((p) => p.id === postPlatformId);
    if (!row) throw new NotFoundException('That platform copy of the post was not found.');

    const state = this.editability(row);
    if (!state.editable) throw new BadRequestException(state.reason);

    const platform = row.socialAccount.platform as PlatformType;
    const asked = (Object.keys(change) as EditableField[]).filter((key) => change[key] !== undefined);
    const unsupported = asked.filter((key) => !state.fields.includes(key));
    if (unsupported.length) {
      throw new BadRequestException(`${PLATFORM_NAMES[platform]} can't change the ${unsupported.join(' or ')} of a live post.`);
    }
    if (!asked.length) throw new BadRequestException('Nothing to change.');
    if (change.text !== undefined && !change.text.trim() && platform !== PlatformType.YOUTUBE) {
      throw new BadRequestException('The text cannot be empty.');
    }
    const max = EDIT_SUPPORT[platform]?.maxText;
    if (max && change.text && change.text.length > max) {
      throw new BadRequestException(`${PLATFORM_NAMES[platform]} allows at most ${max} characters.`);
    }

    const account = row.socialAccount;
    const adapter: any = this.adapters.getAdapter(platform);
    const token: string = await adapter.ensureValidToken(account);
    const id = row.platformPostId!;

    let newId: string | undefined;
    let newUrl: string | undefined;
    try {
      switch (platform) {
        case PlatformType.DISCORD:
          await adapter.editMessage(id, change.text!);
          break;

        case PlatformType.FACEBOOK:
          await axios.post(`https://graph.facebook.com/v18.0/${id}`, { message: change.text }, { params: { access_token: token } });
          break;

        case PlatformType.LINKEDIN:
          await axios.post(
            `https://api.linkedin.com/rest/posts/${encodeURIComponent(id)}`,
            { patch: { $set: { commentary: escapeLinkedIn(change.text!) } } },
            {
              headers: {
                Authorization: `Bearer ${token}`,
                'LinkedIn-Version': process.env.LINKEDIN_API_VERSION || '202405',
                'X-Restli-Protocol-Version': '2.0.0',
                'X-RestLi-Method': 'PARTIAL_UPDATE',
                'Content-Type': 'application/json',
              },
            },
          );
          break;

        case PlatformType.TWITTER: {
          // An edit on X is a new post that replaces the old one, with a new id.
          const response = await axios.post(
            'https://api.x.com/2/tweets',
            { text: change.text, edit_options: { previous_post_id: id } },
            { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } },
          );
          newId = response.data?.data?.id;
          if (newId && row.publishedUrl) newUrl = row.publishedUrl.replace(/status\/\d+/, `status/${newId}`);
          break;
        }

        case PlatformType.YOUTUBE: {
          const headers = { Authorization: `Bearer ${token}` };
          const current = await axios.get('https://www.googleapis.com/youtube/v3/videos', {
            params: { part: 'snippet', id },
            headers,
          });
          const snippet = current.data?.items?.[0]?.snippet;
          if (!snippet) throw new BadRequestException('YouTube: the video was not found on this channel.');
          // videos.update replaces the whole snippet, so everything else is sent back as it was.
          const next: Record<string, any> = {
            title: change.title !== undefined ? change.title.replace(/[<>]/g, '').slice(0, 100) : snippet.title,
            description: change.text !== undefined ? change.text.replace(/[<>]/g, '').slice(0, 5000) : snippet.description,
            categoryId: snippet.categoryId,
            ...(snippet.tags ? { tags: snippet.tags } : {}),
            ...(snippet.defaultLanguage ? { defaultLanguage: snippet.defaultLanguage } : {}),
          };
          if (!next.title?.trim()) throw new BadRequestException('YouTube: a video needs a title.');
          await axios.put(
            'https://www.googleapis.com/youtube/v3/videos',
            { id, snippet: next },
            { params: { part: 'snippet' }, headers },
          );
          break;
        }

        case PlatformType.PINTEREST:
          await axios.patch(
            `${process.env.PINTEREST_API_URL || 'https://api.pinterest.com/v5'}/pins/${id}`,
            {
              ...(change.text !== undefined ? { description: change.text } : {}),
              ...(change.title !== undefined ? { title: change.title.slice(0, 100) } : {}),
              ...(change.link !== undefined ? { link: change.link || null } : {}),
            },
            { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } },
          );
          break;

        case PlatformType.GOOGLE_BUSINESS:
          await axios.patch(
            `https://mybusiness.googleapis.com/v4/${id}`,
            { summary: change.text },
            { params: { updateMask: 'summary' }, headers: { Authorization: `Bearer ${token}` } },
          );
          break;

        case PlatformType.MASTODON: {
          if (!account.metadata?.instanceUrl) {
            throw new BadRequestException('Mastodon: this account has no instance address. Reconnect it.');
          }
          // https only, and never a private or loopback address.
          const instance = safeInstanceUrl(account.metadata.instanceUrl);
          const url = `${instance}/api/v1/statuses/${encodeURIComponent(String(id))}`;
          await axios.put(url, { status: change.text }, {
            ...publicFetchOptions(url),
            headers: { Authorization: `Bearer ${token}` },
          });
          break;
        }

        default:
          throw new BadRequestException(EDIT_SUPPORT[platform]?.reason || 'Editing is not available for this platform.');
      }
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ForbiddenException) throw error;
      this.logger.warn(`Edit of ${platform} post ${id} failed: ${apiMessage(error, platform)}`);
      throw new BadRequestException(apiMessage(error, platform));
    }

    // The platform took it: bring Soocify's copy in line.
    if (change.text !== undefined) row.platformSpecificContent = change.text;
    if (newId) row.platformPostId = newId;
    if (newUrl) row.publishedUrl = newUrl;
    row.analytics = {
      ...(row.analytics || {}),
      edit: {
        ...((row.analytics as any)?.edit || {}),
        at: new Date().toISOString(),
        count: Number((row.analytics as any)?.edit?.count || 0) + 1,
        ...(change.title !== undefined ? { title: change.title } : {}),
        ...(change.link !== undefined ? { link: change.link } : {}),
      },
    };
    await this.postPlatformRepository.save(row);

    return {
      postId: post.id,
      postPlatformId: row.id,
      platform,
      updated: asked,
      platformPostId: row.platformPostId,
      url: row.publishedUrl,
      ...(newId ? { note: 'X gives an edited post a new id; the link now points at the edited version.' } : {}),
    };
  }
}

/**
 * LinkedIn's "little" text format treats these characters as markup; left
 * bare, the post is rejected or loses text.
 */
export function escapeLinkedIn(text: string): string {
  const escaped = text.replace(/[\\|{}@\[\]()<>#*_~]/g, (char) => `\\${char}`);
  // Hashtags stay hashtags: LinkedIn's template for one is {hashtag|\#|word}.
  return escaped.replace(/\\#([\p{L}\p{N}\\_]+)/gu, (_m, word: string) => `{hashtag|\\#|${word}}`);
}
