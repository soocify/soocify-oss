import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';

/** Where a stored file came from. */
export type MediaAssetSource = 'upload' | 'direct_upload' | 'ai' | 'mcp' | 'stock' | 'brand' | 'music';

/**
 * A file an organization put in storage, whether or not a post uses it.
 *
 * Storage used to be measured by walking posts' media URLs, so a file only
 * counted once it was in a post — an upload an assistant made for later, or an
 * image generated and kept, was free storage. This row is what makes every
 * stored byte belong to someone, and what the orphan sweep checks before
 * deleting anything.
 */
@Entity('media_assets')
@Index('idx_media_assets_organization', ['organizationId'])
export class MediaAsset extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** The object's key in storage. One row per object. */
  @Column({ type: 'varchar', length: 512, unique: true, name: 'storage_key' })
  storageKey: string;

  @Column({ type: 'text' })
  url: string;

  /** bigint arrives from Postgres as a string; read it as a number. */
  @Column({
    type: 'bigint',
    name: 'size_bytes',
    default: 0,
    transformer: { to: (value: number) => value, from: (value: string | null) => Number(value ?? 0) },
  })
  sizeBytes: number;

  @Column({ type: 'varchar', length: 120, name: 'mime_type', nullable: true })
  mimeType: string | null;

  @Column({ type: 'varchar', length: 30, default: 'upload' })
  source: MediaAssetSource;

  @Column({ type: 'uuid', name: 'created_by_id', nullable: true })
  createdById: string | null;

  /** What the person calls the file; the uploaded file name by default. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  name: string | null;

  /** One folder-like group, e.g. "Brand" or "Q1 launch". */
  @Column({ type: 'varchar', length: 80, nullable: true })
  collection: string | null;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  tags: string[];
}
