import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A music bed available to put behind a generated video.
 *
 * Rows rather than a constant, because whoever writes the post chooses the track — and
 * because an organization can add its own alongside the platform's.
 */
@Entity('music_tracks')
@Index('idx_music_tracks_available', ['organizationId', 'isActive'])
export class MusicTrack extends BaseEntity {
  /**
   * Null for the platform library everyone can use; set for a track an organization
   * uploaded for itself.
   */
  @Column({ type: 'uuid', nullable: true, name: 'organization_id' })
  organizationId: string | null;

  @Column({ type: 'varchar', length: 160 })
  title: string;

  @Column({ type: 'varchar', length: 160, nullable: true })
  artist: string | null;

  @Column({ type: 'text' })
  url: string;

  @Column({ type: 'int', nullable: true, name: 'duration_seconds' })
  durationSeconds: number | null;

  /** "upbeat", "calm", "cinematic" — what someone actually chooses on. */
  @Column({ type: 'varchar', length: 60, nullable: true })
  mood: string | null;

  /**
   * The terms this may be published under.
   *
   * Required, because "we found it online" is how an account gets a copyright strike.
   */
  @Column({ type: 'varchar', length: 120 })
  license: string;

  /** Credit that must appear wherever it is used. Null when the licence needs none. */
  @Column({ type: 'text', nullable: true })
  attribution: string | null;

  /** Where it came from, so the licence can be re-checked later. */
  @Column({ type: 'text', nullable: true, name: 'source_url' })
  sourceUrl: string | null;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'uuid', nullable: true, name: 'uploaded_by_user_id' })
  uploadedByUserId: string | null;
}
