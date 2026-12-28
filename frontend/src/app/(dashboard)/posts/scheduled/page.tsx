'use client';

import { postTitle } from '@/utils/postTitle';
import React, { useState, useEffect } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  IconButton,
  Input,
  Loading,
  PageHeader,
} from '@/components/ui';
import {
  Schedule as ScheduleIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  Cancel as CancelIcon,
} from '@/components/icons';
import { useRouter } from 'next/navigation';
import { startOfMonth, endOfMonth, format, addMonths, subMonths } from 'date-fns';
import api from '@/services/api';
import { useConfirm } from '@/hooks/useConfirm';
import { useSocialAccounts } from '@/hooks/useQueries';

/** One row of GET /posts/scheduled: the active schedule is flattened onto the post. */
interface ScheduledPost {
  id: string;
  title?: string;
  content: string;
  scheduledFor?: string;
  frequency?: string;
  status: string;
  platforms: string[]; // social account ids
  client: { id: string; name: string; companyName?: string } | null;
}

export default function ScheduledPostsPage() {
  const confirm = useConfirm();
  const router = useRouter();
  const [posts, setPosts] = useState<ScheduledPost[]>([]);
  const { data: socialAccounts = [] } = useSocialAccounts();
  const accountPlatform = (id: string) =>
    (socialAccounts as { id: string; platform?: string }[]).find((a) => a.id === id)?.platform;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());

  useEffect(() => {
    fetchScheduledPosts();
  }, [selectedDate]);

  const fetchScheduledPosts = async () => {
    setLoading(true);
    setError(null);
    try {
      const startDate = startOfMonth(selectedDate);
      const endDate = endOfMonth(selectedDate);

      const response = await api.getScheduledPosts({
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString(),
      });

      setPosts(response.data);
    } catch (err: any) {
      console.error('Error fetching scheduled posts:', err);
      setError(err.response?.data?.message || 'Failed to load scheduled posts');
    } finally {
      setLoading(false);
    }
  };

  const handleCancelPost = async (postId: string) => {
    if (!(await confirm({
      title: 'Cancel this scheduled post?',
      message: 'It stays in your library as a draft; it just will not go out.',
      confirmLabel: 'Cancel post',
      destructive: true,
    }))) return;

    try {
      await api.cancelScheduledPost(postId);
      setSuccess('Post cancelled successfully!');
      fetchScheduledPosts();
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to cancel post');
    }
  };

  const handleDeletePost = async (postId: string) => {
    if (!(await confirm({
      title: 'Delete this post?',
      message: 'This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    }))) return;

    try {
      await api.deleteScheduledPost(postId);
      setSuccess('Post deleted successfully!');
      fetchScheduledPosts();
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to delete post');
    }
  };

  const groupPostsByDate = () => {
    const grouped: Record<string, ScheduledPost[]> = {};

    posts.forEach((post) => {
      if (post.scheduledFor) {
        const dateKey = format(new Date(post.scheduledFor), 'yyyy-MM-dd');
        if (!grouped[dateKey]) {
          grouped[dateKey] = [];
        }
        grouped[dateKey].push(post);
      }
    });

    return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b));
  };

  return (
    <div className="w-full">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <PageHeader title="Scheduled Posts" description="Everything queued to go out, by month." />
        <Button onClick={() => router.push('/posts/create')}>
          <ScheduleIcon fontSize="small" />
          Schedule new post
        </Button>
      </div>

      {success && (
        <Alert tone="success" onClose={() => setSuccess(null)} className="mb-4">
          {success}
        </Alert>
      )}
      {error && (
        <Alert tone="danger" onClose={() => setError(null)} className="mb-4">
          {error}
        </Alert>
      )}

      <Card className="mb-6">
        <CardBody className="flex flex-wrap items-end gap-3">
          <Button variant="secondary" onClick={() => setSelectedDate(subMonths(selectedDate, 1))}>
            Previous month
          </Button>
          {/* A native month input replaces MUI's DatePicker: this only ever
              picked a month, and the browser's own control needs no library,
              no locale adapter and no theming. */}
          <Input
            label="Month"
            type="month"
            value={format(selectedDate, 'yyyy-MM')}
            onChange={(e) => {
              const [year, month] = e.target.value.split('-').map(Number);
              if (year && month) setSelectedDate(new Date(year, month - 1, 1));
            }}
            className="w-48"
          />
          <Button variant="secondary" onClick={() => setSelectedDate(addMonths(selectedDate, 1))}>
            Next month
          </Button>
        </CardBody>
      </Card>

      {loading ? (
        <Loading label="Loading scheduled posts…" />
      ) : posts.length === 0 ? (
        <EmptyState
          title={`No posts scheduled for ${format(selectedDate, 'MMMM yyyy')}`}
          description="Schedule your first post to get started."
          action={
            <Button onClick={() => router.push('/posts/create')}>
              <ScheduleIcon fontSize="small" />
              Schedule new post
            </Button>
          }
        />
      ) : (
        <div className="space-y-8">
          {groupPostsByDate().map(([date, datePosts]) => (
            <section key={date}>
              <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-text">
                <ScheduleIcon fontSize="small" />
                {format(new Date(date), 'EEEE, MMMM dd, yyyy')}
                <Badge>
                  {datePosts.length} post{datePosts.length > 1 ? 's' : ''}
                </Badge>
              </h2>

              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {datePosts.map((post) => (
                  <Card key={post.id} className="h-full">
                    <CardBody>
                      <div className="mb-3 flex items-start justify-between gap-2">
                        <Badge tone="info">
                          {post.scheduledFor
                            ? format(new Date(post.scheduledFor), 'hh:mm a')
                            : 'No time'}
                        </Badge>
                        <div className="flex gap-1">
                          <IconButton
                            label="Edit post"
                            onClick={() => router.push(`/posts/${post.id}/edit`)}
                          >
                            <EditIcon fontSize="small" />
                          </IconButton>
                          <IconButton
                            label="Cancel schedule"
                            onClick={() => handleCancelPost(post.id)}
                          >
                            <CancelIcon fontSize="small" />
                          </IconButton>
                          <IconButton
                            label="Delete post"
                            onClick={() => handleDeletePost(post.id)}
                          >
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </div>
                      </div>

                      {postTitle(post.title) && (
                        <p className="mb-1 truncate font-bold text-text">{postTitle(post.title)}</p>
                      )}

                      <p className="mb-3 line-clamp-3 text-sm text-text-muted">{post.content}</p>

                      {post.client && (
                        <p className="mb-2 text-xs text-text-muted">Client: {post.client.name}</p>
                      )}

                      {post.platforms && post.platforms.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {post.platforms.map((accountId) => (
                            <Badge key={accountId}>
                              {accountPlatform(accountId) || 'Unknown'}
                            </Badge>
                          ))}
                        </div>
                      )}

                      {post.frequency &&
                        post.frequency !== 'once' && (
                          <Badge tone="info" className="mt-2">
                            Recurring: {post.frequency}
                          </Badge>
                        )}
                    </CardBody>
                  </Card>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
