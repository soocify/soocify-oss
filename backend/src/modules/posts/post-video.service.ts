import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from './entities/post.entity';
import { ContentType } from '../../common/enums';
import { VideoComposerService, isTransitionKey } from '../media/video-composer.service';
import { MusicLibraryService } from '../media/music-library.service';
import { LinksService } from '../links/links.service';

/**
 * Turning a post's photographs into a video it can publish as.
 *
 * TikTok and YouTube Shorts reject anything that is not video, so a listing with only
 * photographs cannot reach them at all. This is what closes that gap: the post's images
 * become a vertical slideshow, and the post becomes a video post.
 *
 * The call to action carries the post's own short link rather than the site's address.
 * A video cannot be clicked, so the URL has to be short enough to read and type — and
 * being a tracked link, the clicks that follow are attributable to this video rather
 * than lost in general social traffic.
 */
@Injectable()
export class PostVideoService {
  private readonly logger = new Logger(PostVideoService.name);

  constructor(
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    private readonly composer: VideoComposerService,
    private readonly music: MusicLibraryService,
    private readonly links: LinksService,
  ) {}

  /**
   * Build a video for one post and attach it.
   *
   * The images are replaced by the video rather than added to: a post is one kind of
   * thing, and a mixture publishes unpredictably across platforms.
   */
  async generate(
    postId: string,
    organizationId: string,
    options: {
      userId: string;
      /** A track from the organization's library. Silent when omitted. */
      musicTrackId?: string;
      /** Defaults to the post's title. */
      title?: string;
      subtitle?: string;
      callToAction?: string;
      /** How one photograph becomes the next. Defaults to a crossfade. */
      transition?: string;
    },
  ) {
    if (!this.composer.isAvailable) {
      throw new BadRequestException(
        'Video rendering is not available on this server. Check that ffmpeg and a font are installed.',
      );
    }

    const post = await this.postRepository.findOne({ where: { id: postId, organizationId } });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    const images = (post.mediaUrls || []).filter(url => !/\.(mp4|mov|webm|m4v)(\?|$)/i.test(url));

    if (images.length < 2) {
      throw new BadRequestException(
        `A video needs at least two images; this post has ${images.length}. ` +
          'Add more photos, or publish it as an image post.',
      );
    }

    const track = options.musicTrackId
      ? await this.music.findForOrganization(options.musicTrackId, organizationId)
      : null;

    // The link shown on the video. Reused if this post already has one, so regenerating
    // does not leave a trail of codes pointing at the same place with split click counts.
    const shortUrl = post.linkUrl
      ? await this.trackedLinkFor(post, organizationId, options.userId)
      : null;

    const { url, durationSeconds } = await this.composer.composeSlideshow({
      imageUrls: images,
      title: options.title?.trim() || post.title || 'TheNimto',
      subtitle: options.subtitle?.trim(),
      callToAction: options.callToAction?.trim() || (shortUrl ? 'Book on TheNimto' : undefined),
      // Drawn without the scheme: nobody types "https://".
      callToActionUrl: shortUrl?.replace(/^https?:\/\//, ''),
      audioUrl: track?.url,
      // Validated rather than trusted: this reaches an ffmpeg filter name, and
      // an unrecognised one fails the whole render at the last step.
      transition:
        options.transition && isTransitionKey(options.transition)
          ? options.transition
          : undefined,
    });

    post.mediaUrls = [url];
    post.contentType = ContentType.VIDEO;

    await this.postRepository.save(post);

    this.logger.log(`Post ${postId} is now a ${durationSeconds}s video`);

    return {
      message: `Built a ${durationSeconds}s video from ${images.length} images.`,
      videoUrl: url,
      durationSeconds,
      shortUrl,
      // Surfaced so it can be shown with the result: a licence that needs a credit is
      // only useful if somebody sees it before publishing.
      music: track
        ? { title: track.title, artist: track.artist, license: track.license, attribution: track.attribution }
        : null,
    };
  }

  /**
   * The short link this post's video points at.
   *
   * One per post: created the first time, then reused, so clicks accumulate against a
   * single code however often the video is rebuilt.
   */
  private async trackedLinkFor(
    post: Post,
    organizationId: string,
    userId: string,
  ): Promise<string | null> {
    try {
      const existing = await this.links.list(organizationId);
      const already = existing.find((link: any) => link.postId === post.id);

      if (already?.shortUrl) return already.shortUrl;

      const created = await this.links.create(
        organizationId,
        {
          url: post.linkUrl!,
          label: post.title ? `${post.title} — video` : 'Video call to action',
          postId: post.id,
        },
        userId,
      );

      return created.shortUrl;
    } catch (error) {
      // The video is the point; a link that could not be made is not worth failing for.
      this.logger.warn(`Could not make a tracked link for post ${post.id}: ${error}`);
      return null;
    }
  }
}
