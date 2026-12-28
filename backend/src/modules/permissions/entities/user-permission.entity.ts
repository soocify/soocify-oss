import { Column, Entity, Index, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Permission } from './permission.entity';
import { User } from '../../users/entities/user.entity';

/**
 * One person's exception to their role, inside one organization.
 *
 * Not a copy of the role: only the differences are stored. A permission with no row
 * here follows whatever the role says, so changing the role still moves everyone who
 * has not been given an explicit exception.
 */
@Entity('user_permissions')
@Unique(['userId', 'organizationId', 'permissionId'])
@Index('idx_user_permissions_lookup', ['userId', 'organizationId'])
export class UserPermission extends BaseEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'uuid', name: 'permission_id' })
  permissionId: string;

  /** true adds what the role lacks; false removes what the role has. */
  @Column({ type: 'boolean', name: 'is_granted' })
  isGranted: boolean;

  @Column({ type: 'uuid', nullable: true, name: 'granted_by_user_id' })
  grantedByUserId: string | null;

  /** Why the exception was made, for whoever reads it months later. */
  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @ManyToOne(() => Permission, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'permission_id' })
  permission: Permission;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;
}
