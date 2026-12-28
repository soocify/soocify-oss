import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { MusicTrack } from './entities/music-track.entity';
import { MediaService } from './media.service';
import { getErrorMessage } from '../../common/utils';

/**
 * The music somebody can put behind a generated video.
 *
 * Two sources, one list: the platform's curated tracks, which every organization may use,
 * and whatever an organization has uploaded for itself. The picker shows both, because to
 * the person writing a post the distinction is uninteresting — they want a track that
 * suits the venue.
 *
 * The licence travels with the track and is shown at the point of choosing. That is the
 * only moment it matters: by the time a video is published, nobody is going to go back
 * and check whether the music was cleared.
 */
@Injectable()
export class MusicLibraryService {
  private readonly logger = new Logger(MusicLibraryService.name);

  /** Long enough for a 12-second slideshow with room to spare; small enough to store. */
  private static readonly MAX_TRACK_BYTES = 20 * 1024 * 1024;

  private static readonly ALLOWED_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/aac', 'audio/mp4'];

  constructor(
    @InjectRepository(MusicTrack)
    private readonly trackRepository: Repository<MusicTrack>,
    private readonly mediaService: MediaService,
  ) {}

  /** Everything this organization may choose from: the shared library, plus its own. */
  async available(organizationId: string): Promise<MusicTrack[]> {
    const [shared, own] = await Promise.all([
      this.trackRepository.find({
        where: { organizationId: IsNull(), isActive: true },
        order: { title: 'ASC' },
      }),
      this.trackRepository.find({
        where: { organizationId, isActive: true },
        order: { createdAt: 'DESC' },
      }),
    ]);

    // Their own first: someone who uploaded a track is usually looking for it.
    return [...own, ...shared];
  }

  /**
   * One track, if this organization is allowed it.
   *
   * Scoped deliberately: a track id from another organization must not resolve, or one
   * customer's uploaded music ends up behind another customer's video.
   */
  async findForOrganization(id: string, organizationId: string): Promise<MusicTrack> {
    const track = await this.trackRepository.findOne({ where: { id, isActive: true } });

    if (!track || (track.organizationId && track.organizationId !== organizationId)) {
      throw new NotFoundException('That track is not available to your organization');
    }

    return track;
  }

  /**
   * Add a track an organization owns or has licensed.
   *
   * `license` is required rather than optional. Somebody has to state the terms at the
   * moment of upload, while they still have the source page open — asked later, the
   * honest answer is usually "I do not remember".
   */
  async upload(input: {
    file: Express.Multer.File;
    organizationId: string;
    userId: string;
    title: string;
    license: string;
    artist?: string;
    mood?: string;
    attribution?: string;
    sourceUrl?: string;
  }): Promise<MusicTrack> {
    const { file } = input;

    if (!file) {
      throw new BadRequestException('No audio file provided');
    }

    if (!MusicLibraryService.ALLOWED_TYPES.includes(file.mimetype)) {
      throw new BadRequestException('Upload an MP3, WAV, AAC or M4A file.');
    }

    if (file.size > MusicLibraryService.MAX_TRACK_BYTES) {
      throw new BadRequestException('That track is larger than 20MB.');
    }

    if (!input.title?.trim() || !input.license?.trim()) {
      throw new BadRequestException('A title and the licence terms are both required.');
    }

    try {
      const stored = await this.mediaService.uploadFile(file, {
        organizationId: input.organizationId,
        userId: input.userId,
        source: 'music',
      });

      const track = await this.trackRepository.save(
        this.trackRepository.create({
          organizationId: input.organizationId,
          uploadedByUserId: input.userId,
          title: input.title.trim(),
          artist: input.artist?.trim() || null,
          url: stored.url,
          mood: input.mood?.trim() || null,
          license: input.license.trim(),
          attribution: input.attribution?.trim() || null,
          sourceUrl: input.sourceUrl?.trim() || null,
          isActive: true,
        }),
      );

      this.logger.log(`Added music "${track.title}" for organization ${input.organizationId}`);

      return track;
    } catch (error) {
      this.logger.error(`Could not store the track: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Retire a track.
   *
   * Deactivated rather than deleted: videos already published used it, and the licence
   * record is what proves they were entitled to. Only an organization's own tracks —
   * the shared library is the platform's to manage.
   */
  async retire(id: string, organizationId: string): Promise<{ message: string }> {
    const track = await this.trackRepository.findOne({ where: { id, organizationId } });

    if (!track) {
      throw new NotFoundException('No such track in your library');
    }

    track.isActive = false;
    await this.trackRepository.save(track);

    return { message: `"${track.title}" removed from your library` };
  }
}
