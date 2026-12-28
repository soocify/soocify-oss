import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A saved set of editor settings.
 *
 * The reason an agency's output looks like one agency's output rather than like
 * whoever happened to cut it. A brand kit says what a client's colours are; a
 * template says what their videos are made of — this crop, this grade, this
 * caption style, this end card.
 *
 * Settings are stored as JSON rather than as columns on purpose. The editor
 * gains controls every few weeks, and a template is a snapshot of whatever it
 * offered on the day it was saved. Modelling each control as a column means a
 * migration per control and a table nobody can read; the trade is that nothing
 * here is queryable, which is fine because nothing ever queries it — a template
 * is fetched by id and applied whole.
 */
@Entity('video_templates')
@Index(['organizationId'])
export class VideoTemplate extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  /** Which client this is for, when an agency runs several. */
  @Column({ type: 'uuid', nullable: true, name: 'client_id' })
  clientId: string | null;

  /**
   * The editor's state. Deliberately untyped at the database boundary: the
   * editor owns the shape, and a template saved by an older version is applied
   * by a newer one field by field rather than wholesale.
   */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  settings: Record<string, unknown>;

  /** A frame from whatever it was saved off, so the list is not a list of names. */
  @Column({ type: 'text', nullable: true, name: 'preview_url' })
  previewUrl: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'created_by' })
  createdBy: string | null;
}
