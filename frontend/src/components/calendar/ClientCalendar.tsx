'use client';

import React, { useState, useEffect } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  IconButton,
  Input,
  Modal,
  Select,
  Textarea,
} from '@/components/ui';
import {
  ChevronLeft,
  ChevronRight,
  Add as AddIcon,
  Today as TodayIcon,
} from '@/components/icons';
import api from '@/services/api';
import toast from '@/utils/toast';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';

interface Client {
  id: string;
  name: string;
  companyName?: string;
}

interface ScheduledPost {
  id: string;
  title: string;
  content: string;
  scheduledFor: string;
  status: string;
  platforms: string[];
  client?: Client;
  createdAt: string;
}

interface ContentPlan {
  id: string;
  title?: string;
  description?: string;
  plannedDate: string;
  endDate?: string;
  platforms: string[];
  client?: Client;
  isFulfilled: boolean;
  frequency: string;
  frequencyDetails?: {
    daysOfWeek?: number[];
    datesOfMonth?: number[];
  };
  createdAt: string;
}

interface ClientCalendarProps {
  clientId: string;
}

export default function ClientCalendar({ clientId }: ClientCalendarProps) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [scheduledPosts, setScheduledPosts] = useState<ScheduledPost[]>([]);
  const [contentPlans, setContentPlans] = useState<ContentPlan[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [planDialogOpen, setPlanDialogOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  // Content plan form state
  const [socialAccounts, setSocialAccounts] = useState<any[]>([]);
  const [planForm, setPlanForm] = useState({
    title: '',
    description: '',
    plannedDate: '',
    frequency: 'once',
    platforms: [] as string[],
    selectedDays: [] as number[], // 0=Sunday, 1=Monday, ..., 6=Saturday
    selectedMonthDates: [] as number[], // 1-31 for monthly plans
    endDate: '', // End date for recurring plans
  });

  useEffect(() => {
    fetchData();
    fetchSocialAccounts();
  }, [currentDate, clientId]);

  const fetchSocialAccounts = async () => {
    try {
      const response = await api.getSocialAccountsByClient(clientId);
      setSocialAccounts(response.data || []);
    } catch (err) {
      console.error('Failed to load social accounts:', err);
      setSocialAccounts([]);
    }
  };

  // One entry per distinct channel connected for this client.
  const connectedPlatforms = Object.values(
    socialAccounts.reduce((acc: Record<string, any>, account: any) => {
      const id = account.platform;
      if (!acc[id]) acc[id] = { id, name: getPlatformName(id), accountCount: 0 };
      acc[id].accountCount += 1;
      return acc;
    }, {}),
  ) as Array<{ id: string; name: string; accountCount: number }>;

  const fetchData = async () => {
    try {
      setLoading(true);

      // Get start and end of current month
      const year = currentDate.getFullYear();
      const month = currentDate.getMonth();
      const startOfMonth = new Date(year, month, 1);
      const endOfMonth = new Date(year, month + 1, 0, 23, 59, 59);

      // For content plans, fetch all active plans (don't filter by date on backend)
      // We'll filter them on frontend based on recurrence rules
      // This ensures recurring plans show up even if they started in previous months
      const [postsResponse, plansResponse] = await Promise.all([
        api.getScheduledPostsByClient(clientId, {
          startDate: startOfMonth.toISOString(),
          endDate: endOfMonth.toISOString(),
        }),
        api.getContentPlansByClient(clientId, {
          // Don't pass date filters - get all plans for this client
          // We'll filter by recurrence logic on the frontend
        }),
      ]);

      setScheduledPosts(postsResponse.data || []);
      setContentPlans(plansResponse.data || []);
      setLoading(false);
    } catch (error) {
      console.error('Failed to fetch calendar data:', error);
      setScheduledPosts([]);
      setContentPlans([]);
      setLoading(false);
    }
  };

  const handleCreatePlan = async () => {
    try {
      if (!planForm.plannedDate) {
        toast.warning('Please select a planned date');
        return;
      }

      if (planForm.frequency === 'weekly' && planForm.selectedDays.length === 0) {
        toast.warning('Please select at least one day of the week');
        return;
      }

      if (planForm.frequency === 'monthly' && planForm.selectedMonthDates.length === 0) {
        toast.warning('Please select at least one date of the month');
        return;
      }

      const platforms = planForm.platforms;

      const frequencyDetails: Record<string, any> = {};

      // Add selected days for weekly frequency
      if (planForm.frequency === 'weekly' && planForm.selectedDays.length > 0) {
        frequencyDetails.daysOfWeek = planForm.selectedDays;
      }

      // Add selected dates for monthly frequency
      if (planForm.frequency === 'monthly' && planForm.selectedMonthDates.length > 0) {
        frequencyDetails.datesOfMonth = planForm.selectedMonthDates;
      }

      await api.createContentPlan({
        title: planForm.title,
        description: planForm.description,
        plannedDate: planForm.plannedDate, // Send as ISO string
        frequency: planForm.frequency,
        clientId: clientId, // Auto-assign to this client
        platforms,
        frequencyDetails,
        endDate: planForm.endDate || undefined, // Send as ISO string
      });

      // Reset form
      setPlanForm({
        title: '',
        description: '',
        plannedDate: '',
        frequency: 'once',
        platforms: [],
        selectedDays: [],
        selectedMonthDates: [],
        endDate: '',
      });

      // Close dialog and refresh data
      setPlanDialogOpen(false);
      fetchData();

      toast.success('Content plan created successfully!');
    } catch (error) {
      console.error('Failed to create content plan:', error);
      toast.error('Failed to create content plan. Please try again.');
    }
  };

  const getDaysInMonth = (date: Date) => {
    const year = date.getFullYear();
    const month = date.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const daysInMonth = lastDay.getDate();
    const startingDayOfWeek = firstDay.getDay();

    return { daysInMonth, startingDayOfWeek, firstDay, lastDay };
  };

  /**
   * What is actually coming up, from both things this calendar draws.
   *
   * Scheduled posts and planned slots are separate records; reading only the first left
   * the list empty under a calendar full of plan chips. Recurring plans are one row
   * landing on many days, so their next dates are found by walking days forward through
   * the same rule the grid uses rather than reading plannedDate, which is the start.
   */
  const getUpcoming = (limit = 5, horizonDays = 60) => {
    const now = new Date();

    const upcomingPosts = scheduledPosts
      .filter((post) => new Date(post.scheduledFor) >= now)
      .map((post) => ({
        key: `post-${post.id}`,
        kind: 'scheduled' as const,
        title: post.title || 'Untitled post',
        when: new Date(post.scheduledFor),
        platforms: post.platforms ?? [],
      }));

    const upcomingPlans: Array<{
      key: string;
      kind: 'planned';
      title: string;
      when: Date;
      platforms: string[];
    }> = [];

    const cursor = new Date(now);
    cursor.setHours(0, 0, 0, 0);

    for (let day = 0; day < horizonDays && upcomingPlans.length < limit; day += 1) {
      const date = new Date(cursor);
      date.setDate(cursor.getDate() + day);

      getPlansForDate(date).forEach((plan) => {
        if (plan.isFulfilled) return;

        const planned = new Date(plan.plannedDate);
        const when = new Date(date);
        when.setHours(planned.getHours(), planned.getMinutes(), 0, 0);

        if (when < now) return;

        upcomingPlans.push({
          key: `plan-${plan.id}-${when.toISOString()}`,
          kind: 'planned',
          title: plan.title || 'Planned Content',
          when,
          platforms: plan.platforms ?? [],
        });
      });
    }

    return [...upcomingPosts, ...upcomingPlans]
      .sort((a, b) => a.when.getTime() - b.when.getTime())
      .slice(0, limit);
  };

  const getPlansForDate = (date: Date) => {
    return contentPlans.filter((plan) => {
      // Normalize dates to remove time component for comparison
      const planDate = new Date(plan.plannedDate);
      planDate.setHours(0, 0, 0, 0);

      const checkDate = new Date(date);
      checkDate.setHours(0, 0, 0, 0);

      // Debug logging
      if (plan.frequency === 'weekly' && checkDate.getDay() === 1) {
        console.log('Checking weekly plan for Monday:', {
          checkDate: checkDate.toISOString(),
          planDate: planDate.toISOString(),
          endDate: plan.endDate,
          isAfterStart: checkDate >= planDate,
          daysOfWeek: plan.frequencyDetails?.daysOfWeek,
          dayOfWeek: checkDate.getDay(),
        });
      }

      // Check if date is before the plan start date
      if (checkDate < planDate) {
        return false;
      }

      // Check if plan has ended
      if (plan.endDate) {
        const endDate = new Date(plan.endDate);
        endDate.setHours(23, 59, 59, 999); // End of day
        if (checkDate > endDate) {
          return false;
        }
      }

      // Check based on frequency
      if (plan.frequency === 'once') {
        // One-time plans only show on the exact date
        return (
          planDate.getDate() === checkDate.getDate() &&
          planDate.getMonth() === checkDate.getMonth() &&
          planDate.getFullYear() === checkDate.getFullYear()
        );
      } else if (plan.frequency === 'daily') {
        // Daily plans show every day from start to end
        return true;
      } else if (plan.frequency === 'weekly') {
        // Weekly plans show on selected days of week
        const dayOfWeek = checkDate.getDay(); // 0=Sunday, 6=Saturday
        const daysOfWeek = plan.frequencyDetails?.daysOfWeek || [];
        return daysOfWeek.includes(dayOfWeek);
      } else if (plan.frequency === 'monthly') {
        // Monthly plans show on selected dates of month
        const dateOfMonth = checkDate.getDate(); // 1-31
        const datesOfMonth = plan.frequencyDetails?.datesOfMonth || [];
        return datesOfMonth.includes(dateOfMonth);
      }

      return false;
    });
  };

  const getPostsForDate = (date: Date) => {
    return scheduledPosts.filter((post) => {
      const postDate = new Date(post.scheduledFor);
      return (
        postDate.getDate() === date.getDate() &&
        postDate.getMonth() === date.getMonth() &&
        postDate.getFullYear() === date.getFullYear()
      );
    });
  };

  const previousMonth = () => {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1));
  };

  const nextMonth = () => {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1));
  };

  const goToToday = () => {
    setCurrentDate(new Date());
  };

  const { daysInMonth, startingDayOfWeek } = getDaysInMonth(currentDate);
  const monthName = currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  const handleDateClick = (day: number) => {
    const clickedDate = new Date(currentDate.getFullYear(), currentDate.getMonth(), day);
    setSelectedDate(clickedDate);
    setDialogOpen(true);
  };

  const handleDayToggle = (dayIndex: number) => {
    setPlanForm((prev) => {
      const newSelectedDays = prev.selectedDays.includes(dayIndex)
        ? prev.selectedDays.filter((d) => d !== dayIndex)
        : [...prev.selectedDays, dayIndex].sort();
      return { ...prev, selectedDays: newSelectedDays };
    });
  };

  const handleMonthDateToggle = (date: number) => {
    setPlanForm((prev) => {
      const newSelectedDates = prev.selectedMonthDates.includes(date)
        ? prev.selectedMonthDates.filter((d) => d !== date)
        : [...prev.selectedMonthDates, date].sort((a, b) => a - b);
      return { ...prev, selectedMonthDates: newSelectedDates };
    });
  };

  const daysOfWeek = [
    { label: 'Sun', value: 0 },
    { label: 'Mon', value: 1 },
    { label: 'Tue', value: 2 },
    { label: 'Wed', value: 3 },
    { label: 'Thu', value: 4 },
    { label: 'Fri', value: 5 },
    { label: 'Sat', value: 6 },
  ];

  // Generate dates 1-31 for monthly selector
  const monthDates = Array.from({ length: 31 }, (_, i) => i + 1);

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-xl font-semibold text-text">Content Calendar</h2>
        <div className="flex gap-4">
          <Button
            icon={<AddIcon fontSize="small" />}
            onClick={() => {
              const today = new Date().toISOString().split('T')[0];
              setPlanForm({ ...planForm, plannedDate: today });
              setPlanDialogOpen(true);
            }}
          >
            Plan Content
          </Button>
          <Button variant="primary" icon={<AddIcon fontSize="small" />} onClick={() => setDialogOpen(true)}>
            Schedule Post
          </Button>
        </div>
      </div>

      <div className="mb-6 rounded-xl border border-border bg-surface p-4">
        <div className="mb-4 flex items-center justify-between">
          <IconButton label="Previous month" onClick={previousMonth}>
            <ChevronLeft />
          </IconButton>

          <div className="flex items-center gap-4">
            <p className="text-lg font-semibold text-text">{monthName}</p>
            <Button size="sm" icon={<TodayIcon fontSize="small" />} onClick={goToToday}>
              Today
            </Button>
          </div>

          <IconButton label="Next month" onClick={nextMonth}>
            <ChevronRight />
          </IconButton>
        </div>

        <div className="flex justify-center gap-6 border-t border-border pt-4">
          <span className="flex items-center gap-2 text-xs text-text">
            <span className="size-3 rounded bg-success" />
            Scheduled Post
          </span>
          <span className="flex items-center gap-2 text-xs text-text">
            <span className="size-3 rounded bg-warning" />
            Planned (Not Scheduled)
          </span>
        </div>
      </div>

      <div className="mb-6 rounded-xl border border-border bg-surface p-4">
        <div className="mb-2 grid grid-cols-7 gap-2">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
            <p key={day} className="text-center text-sm font-semibold text-text-muted">
              {day}
            </p>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-2">
          {/* Empty cells for days before month starts */}
          {Array.from({ length: startingDayOfWeek }).map((_, index) => (
            <div key={`empty-${index}`} className="h-[120px] rounded-lg bg-surface-sunken" />
          ))}

          {Array.from({ length: daysInMonth }).map((_, index) => {
            const day = index + 1;
            const date = new Date(currentDate.getFullYear(), currentDate.getMonth(), day);
            const postsForDay = getPostsForDate(date);
            const plansForDay = getPlansForDate(date);
            const unfulfilled = plansForDay.filter((p) => !p.isFulfilled);
            const isToday =
              new Date().getDate() === day &&
              new Date().getMonth() === currentDate.getMonth() &&
              new Date().getFullYear() === currentDate.getFullYear();

            return (
              <button
                key={day}
                type="button"
                onClick={() => handleDateClick(day)}
                className={`h-[120px] overflow-hidden rounded-lg p-2 text-left transition-colors hover:bg-surface-muted ${
                  isToday ? 'border-2 border-brand' : 'border border-border'
                }`}
              >
                <span
                  className={`block text-sm ${
                    isToday ? 'font-bold text-brand' : 'font-medium text-text'
                  }`}
                >
                  {day}
                </span>

                {unfulfilled.map((plan) => (
                  <span
                    key={plan.id}
                    className="mt-1 block truncate rounded border-l-[3px] border-warning bg-warning-surface px-1 text-[0.65rem] text-warning"
                  >
                    {plan.title || 'Planned Content'}
                  </span>
                ))}

                {postsForDay.slice(0, 1).map((post) => (
                  <span
                    key={post.id}
                    className="mt-1 block truncate rounded border-l-[3px] border-success bg-success-surface px-1 text-[0.65rem] text-success"
                  >
                    {post.title}
                  </span>
                ))}

                {postsForDay.length + unfulfilled.length > 1 && (
                  <span className="mt-1 block text-[0.6rem] text-text-muted">
                    +{postsForDay.length + unfulfilled.length - 1} more
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-xl border border-border bg-surface p-6">
        <h3 className="mb-4 text-lg font-semibold text-text">Coming Up</h3>
        {(() => {
          const upcoming = getUpcoming();

          if (upcoming.length === 0) {
            return (
              <p className="text-text-muted">
                Nothing scheduled or planned for the next 60 days.
              </p>
            );
          }

          return (
            <ul className="divide-y divide-border">
              {upcoming.map((entry) => (
                <li key={entry.key} className="py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-text">{entry.title}</span>
                    <Badge tone={entry.kind === 'scheduled' ? 'success' : 'warning'}>
                      {entry.kind === 'scheduled' ? 'Scheduled' : 'Planned'}
                    </Badge>
                  </div>
                  <p className="text-sm text-text-muted">
                    {entry.when.toLocaleString([], {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {entry.platforms.map((platform) => (
                      <Badge key={platform}>{platform}</Badge>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          );
        })()}
      </div>

      <Modal
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        size="md"
        title={
          selectedDate ? `Posts for ${selectedDate.toLocaleDateString()}` : 'Schedule New Post'
        }
        footer={
          <>
            <Button onClick={() => setDialogOpen(false)}>Close</Button>
            <Button variant="primary" onClick={() => setDialogOpen(false)}>
              Create Post
            </Button>
          </>
        }
      >
        {selectedDate && (
          <ul className="divide-y divide-border">
            {getPostsForDate(selectedDate).map((post) => (
              <li key={post.id} className="py-3">
                <p className="text-text">{post.title}</p>
                <p className="text-sm text-text-muted">
                  {new Date(post.scheduledFor).toLocaleTimeString()}
                </p>
              </li>
            ))}
            {getPostsForDate(selectedDate).length === 0 && (
              <li className="py-3 text-text-muted">No posts scheduled for this date</li>
            )}
          </ul>
        )}
      </Modal>

      <Modal
        open={planDialogOpen}
        onClose={() => setPlanDialogOpen(false)}
        size="md"
        title="📅 Plan Content for Client"
        footer={
          <>
            <Button onClick={() => setPlanDialogOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={handleCreatePlan} disabled={!planForm.plannedDate}>
              Create Plan
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Title"
            placeholder="e.g., Product Launch Post"
            value={planForm.title}
            onChange={(e) => setPlanForm({ ...planForm, title: e.target.value })}
          />
          <Textarea
            label="Description"
            rows={3}
            placeholder="Notes about what to post..."
            value={planForm.description}
            onChange={(e) => setPlanForm({ ...planForm, description: e.target.value })}
          />
          <Input
            label="Planned Date & Time"
            type="datetime-local"
            required
            value={planForm.plannedDate}
            onChange={(e) => setPlanForm({ ...planForm, plannedDate: e.target.value })}
            hint={
              planForm.frequency === 'once'
                ? 'When this post should go out.'
                : 'The first occurrence. Recurring plans repeat at this same time of day.'
            }
          />
          <Select
            label="Frequency"
            value={planForm.frequency}
            onChange={(e) =>
              setPlanForm({ ...planForm, frequency: e.target.value, selectedDays: [] })
            }
          >
            <option value="once">One Time</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </Select>

          {planForm.frequency === 'weekly' && (
            <div className="rounded-lg border border-border bg-surface-muted p-4">
              <p className="mb-2 text-sm font-semibold text-text">Select Days of the Week *</p>
              <div className="flex flex-wrap gap-4">
                {daysOfWeek.map((day) => (
                  <Checkbox
                    key={day.value}
                    checked={planForm.selectedDays.includes(day.value)}
                    onChange={() => handleDayToggle(day.value)}
                    label={day.label}
                  />
                ))}
              </div>
              <p className="mt-2 text-xs text-text-muted">
                Content will be planned for these days every week
              </p>
            </div>
          )}

          {planForm.frequency === 'monthly' && (
            <div className="rounded-lg border border-border bg-surface-muted p-4">
              <p className="mb-2 text-sm font-semibold text-text">Select Dates of the Month *</p>
              <div className="grid grid-cols-7 gap-1">
                {monthDates.map((date) => {
                  const on = planForm.selectedMonthDates.includes(date);
                  return (
                    <button
                      key={date}
                      type="button"
                      aria-pressed={on}
                      onClick={() => handleMonthDateToggle(date)}
                      className={`size-9 rounded-lg text-sm transition-colors ${
                        on
                          ? 'bg-success font-semibold text-white'
                          : 'border border-border text-text hover:bg-surface'
                      }`}
                    >
                      {date}
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-text-muted">
                Content will be planned for these dates every month
              </p>
            </div>
          )}

          {(planForm.frequency === 'weekly' ||
            planForm.frequency === 'daily' ||
            planForm.frequency === 'monthly') && (
            <Input
              label="End Date (Optional)"
              type="date"
              value={planForm.endDate}
              onChange={(e) => setPlanForm({ ...planForm, endDate: e.target.value })}
              hint="When to stop creating recurring plans"
            />
          )}

          {/* The channels connected for this client, rather than free text — a plan
              naming a channel that was never connected cannot be acted on. */}
          <div>
            <p className="mb-2 text-[13px] font-medium text-text">Platforms</p>
            <div className="flex flex-col gap-1">
              {connectedPlatforms.map(({ id, name, accountCount }) => (
                <Checkbox
                  key={id}
                  checked={planForm.platforms.includes(id)}
                  onChange={(checked) =>
                    setPlanForm({
                      ...planForm,
                      platforms: checked
                        ? [...planForm.platforms, id]
                        : planForm.platforms.filter((one) => one !== id),
                    })
                  }
                  label={
                    <span className="flex items-center gap-2">
                      <PlatformIcon
                        platform={id}
                        fontSize="small"
                        sx={{ color: getPlatformColor(id) }}
                      />
                      {name}
                      <span className="text-xs text-text-muted">
                        {accountCount} connected {accountCount === 1 ? 'account' : 'accounts'}
                      </span>
                    </span>
                  }
                />
              ))}
            </div>
            <p className="mt-2 text-xs text-text-muted">
              {connectedPlatforms.length === 0
                ? 'No channels connected for this client yet.'
                : 'Which channels this plan is for.'}
            </p>
          </div>
        </div>
      </Modal>
    </div>
  );
}
