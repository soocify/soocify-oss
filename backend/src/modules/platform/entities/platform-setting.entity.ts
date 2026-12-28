import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * Simple key/value store for platform-wide settings a super-admin can edit at
 * runtime (e.g. the USD→NPR FX rate) without a redeploy.
 */
@Entity('platform_settings')
export class PlatformSetting extends BaseEntity {
  @Index('idx_platform_settings_key', { unique: true })
  @Column({ type: 'varchar', length: 100, unique: true })
  key: string;

  @Column({ type: 'text', nullable: true })
  value: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  description: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'updated_by_user_id' })
  updatedByUserId: string | null;
}
