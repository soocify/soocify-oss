'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useTourAction } from '@/hooks/useTourAction';
import {
  Add as AddIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  MoreVert as MoreVertIcon,
  PlayArrow as FillIcon,
  Autorenew as RecycleIcon,
  Schedule as SlotIcon,
} from '@/components/icons';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  Dropdown,
  EmptyState,
  IconButton,
  Loading,
  MenuItem,
  Modal,
  PageHeader,
  Tooltip,
} from '@/components/ui';
import api from '@/services/api';
import { HelpButton } from '@/components/help/HelpProvider';
import { useConfirm } from '@/hooks/useConfirm';
import { usePermissions } from '@/hooks/usePermissions';
import { Category, CategoryFormDialog, TimeSlot } from '@/components/categories/CategoryFormDialog';
import { useOrgChanged } from '@/hooks/useOrgChanged';

interface QueuedPost {
  id: string;
  title: string | null;
  content: string | null;
  status: string;
  publishCount: number;
  lastPublishedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function CategoriesPage() {
  const confirm = useConfirm();
  // What this role may do here: shown once permissions are known. A Viewer only reads.
  const { can: may } = usePermissions();
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);

  const [editing, setEditing] = useState<Category | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const [queueFor, setQueueFor] = useState<Category | null>(null);
  const [queue, setQueue] = useState<QueuedPost[]>([]);
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [menuCategory, setMenuCategory] = useState<Category | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api.getContentCategories();
      setCategories(response.data || []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load categories');
    } finally {
      setLoading(false);
    }
  }, []);

  // A teammate added, edited or removed a category.
  useOrgChanged(['categories'], () => load());

  useEffect(() => {
    load();
  }, [load]);

  // The tour's "create a starter category" step. It fills the form and stops:
  // a tour must not leave rows behind in somebody's account.
  const [tourDraft, setTourDraft] = useState<{
    name: string;
    description: string;
    recycle: boolean;
    slots: TimeSlot[];
  } | null>(null);
  useTourAction('new-category', () => {
    setEditing(null);
    setTourDraft({
      name: 'Quotes',
      description: 'Short evergreen posts that can come round again.',
      recycle: true,
      slots: [
        { dayOfWeek: 2, timeOfDay: '09:00' },
        { dayOfWeek: 4, timeOfDay: '13:00' },
      ],
    });
    setDialogOpen(true);
  });

  const openCreate = () => {
    setEditing(null);
    setTourDraft(null);
    setDialogOpen(true);
  };

  const openEdit = (category: Category) => {
    setEditing(category);
    setTourDraft(null);
    setDialogOpen(true);
  };

  const remove = async (category: Category) => {
    if (!(await confirm({
      title: `Delete "${category.name}"?`,
      message: 'Its posts stay in your library.',
      confirmLabel: 'Delete',
      destructive: true,
    }))) return;
    try {
      await api.deleteContentCategory(category.id);
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not delete the category');
    }
  };

  const openQueue = async (category: Category) => {
    setQueueFor(category);
    try {
      const response = await api.getCategoryQueue(category.id);
      setQueue(response.data || []);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load the queue');
    }
  };

  const fillNow = async () => {
    setFilling(true);
    setError(null);
    try {
      const response = await api.fillCategoryQueues();
      const scheduled = response.data?.scheduled ?? 0;
      setNotice(
        scheduled
          ? `${scheduled} post${scheduled === 1 ? '' : 's'} scheduled into upcoming slots`
          : 'Nothing to schedule — every upcoming slot is filled, or the queues are empty',
      );
      await load();
      setTimeout(() => setNotice(null), 5000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not fill the queues');
    } finally {
      setFilling(false);
    }
  };

  return (
    <>
      <div>
        <PageHeader
          title={
            <span className="inline-flex items-center gap-2">
              Categories
              <HelpButton topic="categories-queue" />
            </span>
          }
          description="Say when a category publishes, then drop posts into it — the queue fills the slots"
          action={
            <div className="flex gap-2">
              {may('categories', 'schedule') && (
                <Button icon={<FillIcon />} loading={filling} onClick={fillNow}>
                  Fill queues now
                </Button>
              )}
              {may('categories', 'write') && (
                <Button variant="primary" icon={<AddIcon />} onClick={openCreate}>
                  New category
                </Button>
              )}
            </div>
          }
        />

        {error && (
          <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {notice && (
          <Alert tone="success" className="mb-4" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {loading ? (
          <Loading label="Loading categories…" />
        ) : categories.length === 0 ? (
          <Card>
            <EmptyState
              title="No categories yet"
              description="A category is a bucket of posts with its own posting times — “Blog posts” every Tuesday at 09:00, say. Turn on recycling and its posts come round again instead of being spent."
              action={
                may('categories', 'write') ? (
                  <Button variant="primary" icon={<AddIcon />} onClick={openCreate}>
                    Create your first category
                  </Button>
                ) : undefined
              }
            />
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {categories.map(category => (
              <Card
                key={category.id}
                className="h-full border-t-4"
                style={{ borderTopColor: category.color }}
              >
                <CardBody>
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-[16px] font-semibold text-text">
                        {category.name}
                      </h3>
                      {category.description && (
                        <p className="truncate text-[13px] text-muted">{category.description}</p>
                      )}
                    </div>

                    {(may('categories', 'update') || may('categories', 'delete')) && (
                    <Dropdown
                      trigger={({ toggle }) => (
                        <IconButton label="Category actions" onClick={toggle}>
                          <MoreVertIcon fontSize="small" />
                        </IconButton>
                      )}
                    >
                      {close => (
                        <>
                          {may('categories', 'update') && (
                            <MenuItem
                              icon={<EditIcon fontSize="small" />}
                              onClick={() => {
                                close();
                                openEdit(category);
                              }}
                            >
                              Edit
                            </MenuItem>
                          )}
                          {may('categories', 'delete') && (
                            <MenuItem
                              icon={<DeleteIcon fontSize="small" />}
                              onClick={() => {
                                close();
                                remove(category);
                              }}
                            >
                              Delete
                            </MenuItem>
                          )}
                        </>
                      )}
                    </Dropdown>
                    )}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <Badge>
                      <SlotIcon sx={{ fontSize: 14 }} />
                      {category.slots.length} slot{category.slots.length === 1 ? '' : 's'} a week
                    </Badge>
                    <Badge tone={category.queuedPosts ? 'neutral' : 'warning'}>
                      {category.queuedPosts} post{category.queuedPosts === 1 ? '' : 's'} queued
                    </Badge>
                    {category.recycle && (
                      <Tooltip title="Published posts return to the back of the queue until they expire">
                        <Badge tone="success">
                          <RecycleIcon sx={{ fontSize: 14 }} />
                          Evergreen
                        </Badge>
                      </Tooltip>
                    )}
                  </div>

                  {category.slots.length > 0 && (
                    <div className="mt-4">
                      <p className="text-[12px] text-muted">Publishes</p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {category.slots.map(slot => (
                          <Badge key={`${slot.dayOfWeek}-${slot.timeOfDay}`}>
                            {DAYS[slot.dayOfWeek]} {slot.timeOfDay}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}

                  <Button size="sm" variant="ghost" className="mt-4" onClick={() => openQueue(category)}>
                    View queue
                  </Button>
                </CardBody>
              </Card>
            ))}
          </div>
        )}

        <CategoryFormDialog
          open={dialogOpen}
          editing={editing}
          initialDraft={tourDraft ?? undefined}
          onClose={() => setDialogOpen(false)}
          onSaved={() => load()}
        />

        {/* Queue */}
        <Modal
          open={Boolean(queueFor)}
          onClose={() => setQueueFor(null)}
          size="md"
          title={`${queueFor?.name ?? ''} queue`}
          footer={
            <Button variant="ghost" onClick={() => setQueueFor(null)}>
              Close
            </Button>
          }
        >
          {queue.length === 0 ? (
            <Alert tone="info">
              Nothing queued. Assign posts to this category and they will go out in its slots.
            </Alert>
          ) : (
            <ol className="divide-y divide-border">
              {queue.map((post, index) => (
                <li key={post.id} className="py-2.5">
                  <p className="text-[14px] text-text">
                    {index + 1}. {post.title || post.content?.slice(0, 60) || 'Untitled'}
                  </p>
                  <p className="mt-0.5 text-[12px] text-muted">
                    {[
                      post.publishCount ? `published ${post.publishCount}×` : 'not yet published',
                      post.expired
                        ? 'expired'
                        : post.expiresAt
                          ? `expires ${new Date(post.expiresAt).toLocaleDateString()}`
                          : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Modal>
      </div>
    </>
  );
}
