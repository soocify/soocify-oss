import { Entity, Column, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { User } from '../../users/entities/user.entity';
import { SidebarItem } from './sidebar-item.entity';

// Database column names (snake_case)
type UserSidebarAccessColumns = {
  readonly USER_ID: 'user_id';
  readonly SIDEBAR_ITEM_ID: 'sidebar_item_id';
  readonly GRANTED_BY: 'granted_by';
  readonly GRANTED_AT: 'granted_at';
};

const COLUMNS: UserSidebarAccessColumns = {
  USER_ID: 'user_id',
  SIDEBAR_ITEM_ID: 'sidebar_item_id',
  GRANTED_BY: 'granted_by',
  GRANTED_AT: 'granted_at',
};

@Entity('user_sidebar_access')
@Unique(['userId', 'sidebarItemId'])
@Index('idx_user_sidebar_access_user', ['userId'])
@Index('idx_user_sidebar_access_sidebar_item', ['sidebarItemId'])
export class UserSidebarAccess extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.USER_ID })
  userId: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: COLUMNS.USER_ID })
  user: User;

  @Column({ type: 'uuid', name: COLUMNS.SIDEBAR_ITEM_ID })
  sidebarItemId: string;

  @ManyToOne(() => SidebarItem)
  @JoinColumn({ name: COLUMNS.SIDEBAR_ITEM_ID })
  sidebarItem: SidebarItem;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.GRANTED_BY })
  grantedBy: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: COLUMNS.GRANTED_BY })
  grantedByUser: User;

  @Column({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP', name: COLUMNS.GRANTED_AT })
  grantedAt: Date;
}
