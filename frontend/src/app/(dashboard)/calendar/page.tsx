'use client';

import { postTitle } from '@/utils/postTitle';
import { usePermissions } from '@/hooks/usePermissions';
import { useUser } from '@/hooks/useUser';
import React, { useState, useEffect } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  IconButton,
  Input,
  Modal,
  Select,
  SegmentedControl,
  Tabs,
  Textarea,
  cn,
} from '@/components/ui';
import {
  ChevronLeft,
  ChevronRight,
  Add as AddIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
} from '@/components/icons';
import { useRouter, useSearchParams } from 'next/navigation';
import api from '@/services/api';
import { toast } from '@/utils/toast';
import {
  detectedTimezone,
  timezoneLabel as zoneLabel,
  toZonedInput,
  wallClockDate,
  wallClockToInstant,
  wallTimeInZoneToUtc,
} from '@/utils/timezone';
import { HelpButton } from '@/components/help/HelpProvider';
import { useConfirm } from '@/hooks/useConfirm';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { ORG_CHANGED_EVENT } from '@/lib/liveQueries';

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
  /** Set when a category's queue put this here rather than a person picking the date. */
  category?: { id: string; name: string; color: string } | null;
  createdAt: string;
}

interface FrequencyDetails {
  daysOfWeek?: number[];
  datesOfMonth?: number[];
}

interface ContentPlan {
  /** Who planned it: a Content Creator may delete only their own. */
  createdById?: string;
  id: string;
  title?: string;
  description?: string;
  plannedDate: string;
  endDate?: string;
  platforms: string[];
  client?: Client;
  isFulfilled: boolean;
  frequency: string;
  frequencyDetails?: FrequencyDetails;
  createdAt: string;
}

/** Midnight on the Sunday of this date's week. */
function startOfWeek(date: Date): Date {
  const start = new Date(date);
  start.setDate(start.getDate() - start.getDay());
  start.setHours(0, 0, 0, 0);
  return start;
}

/** The window a view draws, used both to fetch and to lay out. */
function visibleRange(date: Date, view: 'day' | 'week' | 'month'): { start: Date; end: Date } {
  if (view === 'day') {
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setHours(23, 59, 59, 999);
    return { start, end };
  }

  if (view === 'week') {
    const start = startOfWeek(date);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    end.setHours(23, 59, 59, 999);
    return { start, end };
  }

  return {
    start: new Date(date.getFullYear(), date.getMonth(), 1),
    end: new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59),
  };
}

/** Every hour of the day, the rows of the week and day grids. */
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/** "8 AM", "12 PM" — the gutter labels. */
function hourLabel(hour: number): string {
  if (hour === 0) return '12 AM';
  if (hour === 12) return '12 PM';
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
}

const HOUR_HEIGHT = 60;

export default function CalendarPage() {
  const { canAccessPage, can: may } = usePermissions();
  // What this role may do here, shown once permissions are known. A Viewer reads the
  // calendar and nothing else; the server refuses the rest.
  const canPlan = may('calendar', 'write');
  const canEditPlans = may('calendar', 'update');
  const canDeletePlans = may('calendar', 'delete');
  const { user: me } = useUser();
  // A Content Creator edits anyone's planned content but deletes only their own.
  const mayDeletePlan = (plan?: { createdById?: string } | null) =>
    canDeletePlans && (me?.role !== 'content_creator' || plan?.createdById === me?.id);
  const canCreatePosts = may('posts', 'write');
  const confirm = useConfirm();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [currentDate, setCurrentDate] = useState(new Date());
  // The organization's zone (company, agency or creator account alike). Everything on the
  // grid is read and written in it, so a plan at 9:00 AM means 9:00 AM there whatever the
  // browser's own zone is. Until it loads, the device's zone stands in.
  const [orgTimezone, setOrgTimezone] = useState(detectedTimezone());
  const [zoneKnown, setZoneKnown] = useState(false);
  useEffect(() => {
    api
      .getOrganization()
      .then((response) => {
        const zone = response.data?.data?.timezone ?? response.data?.timezone;
        if (zone) setOrgTimezone(zone);
      })
      .catch(() => undefined)
      .finally(() => setZoneKnown(true));
  }, []);

  /** An instant as the wall clock of the organization, as a Date the grid code can read. */
  const toOrgWall = (instant: string | Date | null | undefined) =>
    instant ? `${toZonedInput(new Date(instant), orgTimezone)}:00` : instant;
  /** The organization's current wall clock. */
  const orgNow = () => wallClockDate(new Date(), orgTimezone);
  /** Which grid is drawn: an hour-by-hour week or day, or the month overview. */
  const [view, setView] = useState<'day' | 'week' | 'month'>('week');
  /** Platform filter across every view. Empty means all of them. */
  const [platformFilter, setPlatformFilter] = useState('');
  /** Set when the sidebar opened one channel's Publish view. */
  const accountFilter = searchParams?.get('account') || '';
  const [categoryFilter, setCategoryFilter] = useState('');
  /** The undated-drafts rail, which Buffer keeps beside the grid. */
  const [showUndated, setShowUndated] = useState(false);
  const [undatedPosts, setUndatedPosts] = useState<ScheduledPost[]>([]);
  const [scheduledPosts, setScheduledPosts] = useState<ScheduledPost[]>([]);
  const [contentPlans, setContentPlans] = useState<ContentPlan[]>([]);
  /**
   * Categories carry a weekly rhythm of their own — "Promotions, Tuesdays at 9".
   * Those slots recur indefinitely, so they belong on the grid beside the one-off
   * plans rather than only on the Categories page.
   */
  const [categories, setCategories] = useState<any[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [planDialogOpen, setPlanDialogOpen] = useState(false);
  // The plan being edited, or null when the dialog is creating a new one.
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState(0);
  // The plan being previewed. Clicking a chip should answer "what is this?" before
  // dropping anyone into a form.
  const [viewingPlan, setViewingPlan] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [clients, setClients] = useState<any[]>([]);
  const [socialAccounts, setSocialAccounts] = useState<any[]>([]);

  // Content plan form state
  const [planForm, setPlanForm] = useState({
    title: '',
    description: '',
    plannedDate: '',
    frequency: 'once',
    clientId: '',
    platforms: [] as string[],
    selectedDays: [] as number[],
    selectedMonthDates: [] as number[],
    endDate: '',
  });

  useEffect(() => {
    // Not before the organization's zone is known: the times would be laid out in the
    // device's zone first and then jump.
    if (!zoneKnown) return;
    fetchData();
    fetchClients();
    fetchSocialAccounts();
    fetchCategories();
    fetchUndated();
  }, [currentDate, view, zoneKnown, orgTimezone]);

  // A teammate scheduled, moved, published or deleted a post: reload what is on screen.
  useEffect(() => {
    if (!zoneKnown) return;
    const onChanged = (event: Event) => {
      const resources: string[] = (event as CustomEvent).detail?.resources ?? [];
      if (!resources.includes('posts') && !resources.includes('content-plans')) return;
      fetchData(true);
      fetchUndated();
    };
    window.addEventListener(ORG_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ORG_CHANGED_EVENT, onChanged);
    // fetchData reads the current view and date, so it is re-bound when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDate, view, zoneKnown, orgTimezone]);

  // A calendar entry names platforms, not accounts, so opening one channel's Publish
  // view narrows to that account's platform — the closest the grid can honestly do.
  useEffect(() => {
    if (!accountFilter || !socialAccounts.length) return;
    const account = socialAccounts.find((entry: any) => entry.id === accountFilter);
    if (account?.platform) setPlatformFilter(account.platform);
  }, [accountFilter, socialAccounts]);

  // One entry per distinct platform the organization has actually connected, since a
  // plan targets a channel rather than an individual account.
  const connectedPlatforms = Object.values(
    socialAccounts.reduce((acc: Record<string, any>, account: any) => {
      const id = account.platform;
      if (!acc[id]) {
        acc[id] = { id, name: getPlatformName(id), accountCount: 0 };
      }
      acc[id].accountCount += 1;
      return acc;
    }, {}),
  ) as Array<{ id: string; name: string; accountCount: number }>;

  /** `quiet` refreshes in place, without the loading state, for pushed changes. */
  const fetchData = async (quiet = false) => {
    try {
      if (!quiet) setLoading(true);

      // The window the grid is about to draw. A week can straddle two months, so
      // fetching "the current month" would leave the tail of the week empty.
      const { start: rangeStart, end: rangeEnd } = visibleRange(currentDate, view);

      // Fetch both scheduled posts and content plans
      // For content plans, fetch all active plans (don't filter by date on backend)
      // We'll filter them on frontend based on recurrence rules
      const [postsResponse, plansResponse] = await Promise.all([
        api.getScheduledPosts({
          startDate: wallClockToInstant(rangeStart, orgTimezone).toISOString(),
          endDate: wallClockToInstant(rangeEnd, orgTimezone).toISOString(),
        }),
        api.getContentPlans({
          // Don't pass date filters - get all active plans
          // We'll filter by recurrence logic on the frontend
        }),
      ]);

      // Times come back as real instants; the grid wants them as the organization's wall clock.
      setScheduledPosts(
        (postsResponse.data || []).map((post: any) => ({
          ...post,
          scheduledFor: toOrgWall(post.scheduledFor) ?? post.scheduledFor,
        })),
      );
      setContentPlans(
        (plansResponse.data || []).map((plan: any) => ({
          ...plan,
          plannedDate: toOrgWall(plan.plannedDate) ?? plan.plannedDate,
        })),
      );
      setLoading(false);
    } catch (error) {
      console.error('Failed to fetch calendar data:', error);
      setScheduledPosts([]);
      setContentPlans([]);
      setLoading(false);
    }
  };

  /** Drafts and approvals with no date yet — the rail on the right. */
  const fetchUndated = async () => {
    try {
      const response = await api.getPosts({ status: 'draft', limit: 50 });
      const rows: ScheduledPost[] = response.data?.data || response.data || [];
      setUndatedPosts(rows.filter((post: any) => !post.scheduledFor));
    } catch {
      setUndatedPosts([]);
    }
  };

  const fetchCategories = async () => {
    try {
      const response = await api.getContentCategories();
      setCategories(response.data || []);
    } catch {
      setCategories([]);
    }
  };

  const fetchSocialAccounts = async () => {
    try {
      const response = await api.getSocialAccounts();
      setSocialAccounts(response.data || []);
    } catch (err) {
      console.error('Failed to load social accounts:', err);
      setSocialAccounts([]);
    }
  };

  const fetchClients = async () => {
    try {
      const response = await api.getClients();
      setClients(response.data || []);
    } catch (error) {
      console.error('Failed to fetch clients:', error);
      setClients([]);
    }
  };

  const [savingPlan, setSavingPlan] = useState(false);
  const [deletingPlan, setDeletingPlan] = useState(false);

  const handleCreatePlan = async () => {
    if (savingPlan) return;
    setSavingPlan(true);
    try {
      if (!planForm.plannedDate) {
        toast.error('Please select a planned date');
        return;
      }

      // A plan with no channel cannot be filled: Create post would have no accounts
      // to preselect and nothing to schedule to.
      if (planForm.platforms.length === 0) {
        toast.error('Select at least one channel');
        return;
      }

      if (planForm.frequency === 'weekly' && planForm.selectedDays.length === 0) {
        toast.error('Please select at least one day of the week');
        return;
      }

      if (planForm.frequency === 'monthly' && planForm.selectedMonthDates.length === 0) {
        toast.error('Please select at least one date of the month');
        return;
      }

      const platforms = planForm.platforms;

      const frequencyDetails: Record<string, any> = {};

      if (planForm.frequency === 'weekly' && planForm.selectedDays.length > 0) {
        frequencyDetails.daysOfWeek = planForm.selectedDays;
      }

      if (planForm.frequency === 'monthly' && planForm.selectedMonthDates.length > 0) {
        frequencyDetails.datesOfMonth = planForm.selectedMonthDates;
      }

      const payload = {
        title: planForm.title,
        description: planForm.description,
        // The time was typed as the organization's wall clock; send the instant it names.
        plannedDate: wallTimeInZoneToUtc(planForm.plannedDate, orgTimezone).toISOString(),
        frequency: planForm.frequency,
        clientId: planForm.clientId || undefined,
        platforms,
        frequencyDetails,
        endDate: planForm.endDate || undefined, // Send as ISO string
      };

      if (editingPlanId) {
        await api.updateContentPlan(editingPlanId, payload as any);
      } else {
        await api.createContentPlan(payload as any);
      }

      // Reset form
      setPlanForm({
        title: '',
        description: '',
        plannedDate: '',
        frequency: 'once',
        clientId: '',
        platforms: [],
        selectedDays: [],
        selectedMonthDates: [],
        endDate: '',
      });

      // Close dialog and refresh data
      setEditingPlanId(null);
      setPlanDialogOpen(false);
      fetchData();

      toast.success(editingPlanId ? 'Plan updated' : 'Plan created');
    } catch (error) {
      console.error('Failed to create content plan:', error);
      toast.error(
        editingPlanId
          ? 'Could not save the plan. Please try again.'
          : 'Could not create the plan. Please try again.',
      );
    } finally {
      setSavingPlan(false);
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
   * What is actually coming up, from both things the calendar draws.
   *
   * Scheduled posts and planned slots are separate records, and the list below used to
   * read only the first — so a calendar full of yellow plan chips sat above "No
   * scheduled posts yet". It also sorted from the beginning of time and took the first
   * five, which is the oldest five, not the next five.
   *
   * A recurring plan is one row that lands on many days, so its next dates are found by
   * walking days forward through the same rule the grid uses, rather than reading
   * plannedDate — which for a daily plan is the day it started, usually in the past.
   */
  const getUpcoming = (limit = 5, horizonDays = 60) => {
    const now = orgNow();

    const upcomingPosts = scheduledPosts
      .filter((post) => new Date(post.scheduledFor) >= now)
      .map((post) => ({
        key: `post-${post.id}`,
        kind: 'scheduled' as const,
        title: postTitle(post.title) || post.content,
        when: new Date(post.scheduledFor),
        platforms: post.platforms ?? [],
        client: post.client,
      }));

    const upcomingPlans: Array<{
      key: string;
      kind: 'planned';
      title: string;
      when: Date;
      platforms: string[];
      client?: Client;
    }> = [];

    const cursor = new Date(now);
    cursor.setHours(0, 0, 0, 0);

    for (let day = 0; day < horizonDays && upcomingPlans.length < limit; day += 1) {
      const date = new Date(cursor);
      date.setDate(cursor.getDate() + day);

      getPlansForDate(date).forEach((plan) => {
        if (plan.isFulfilled) return;

        // The plan carries the time of day; the recurrence only decides which days.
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
          client: plan.client,
        });
      });
    }

    return [...upcomingPosts, ...upcomingPlans]
      .sort((a, b) => a.when.getTime() - b.when.getTime())
      .slice(0, limit);
  };

  /**
   * A category's recurring slots on one day.
   *
   * Unlike a plan, these have no end: a category posts every Tuesday at nine until
   * somebody turns it off. Filtered by the platform picker like everything else.
   */
  const getCategorySlotsForDate = (date: Date) => {
    const slots: Array<{ category: any; slot: any; when: Date }> = [];

    for (const category of categories) {
      if (category.isActive === false) continue;

      for (const slot of category.slots || []) {
        if (slot.isActive === false) continue;
        if (slot.dayOfWeek !== date.getDay()) continue;

        const [hours, minutes] = (slot.timeOfDay || '00:00').split(':').map(Number);
        const when = new Date(date);
        when.setHours(hours || 0, minutes || 0, 0, 0);
        slots.push({ category, slot, when });
      }
    }

    return slots.sort((a, b) => a.when.getTime() - b.when.getTime());
  };

  /** The category slots landing in one hour of one day. */
  const categorySlotsInHour = (date: Date, hour: number) =>
    getCategorySlotsForDate(date).filter((entry) => entry.when.getHours() === hour);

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

  const getPlansForDate = (date: Date) => {
    return contentPlans.filter((plan) => {
      // Normalize dates to remove time component for comparison
      const planDate = new Date(plan.plannedDate);
      planDate.setHours(0, 0, 0, 0);

      const checkDate = new Date(date);
      checkDate.setHours(0, 0, 0, 0);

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

  /**
   * Open a plan for editing.
   *
   * datetime-local wants "YYYY-MM-DDTHH:mm" in local time, which is not what toISOString
   * gives — that would shift the plan by the timezone offset every time it was opened.
   */
  const handleEditPlan = (plan: any) => {
    const planned = new Date(plan.plannedDate);
    const localInput = new Date(planned.getTime() - planned.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);

    setEditingPlanId(plan.id);
    setPlanForm({
      title: plan.title || '',
      description: plan.description || '',
      plannedDate: localInput,
      frequency: plan.frequency || 'once',
      clientId: plan.clientId || plan.client?.id || '',
      platforms: plan.platforms || [],
      selectedDays: plan.frequencyDetails?.daysOfWeek || [],
      selectedMonthDates: plan.frequencyDetails?.datesOfMonth || [],
      endDate: plan.endDate ? new Date(plan.endDate).toISOString().slice(0, 10) : '',
    });
    setPlanDialogOpen(true);
  };

  const handleDeletePlan = async () => {
    if (!editingPlanId || deletingPlan) return;
    if (!(await confirm({
      title: 'Delete this content plan?',
      message: 'Posts already created from it are not affected.',
      confirmLabel: 'Delete',
      destructive: true,
    }))) {
      return;
    }

    setDeletingPlan(true);
    try {
      await api.deleteContentPlan(editingPlanId);
      setPlanDialogOpen(false);
      setEditingPlanId(null);
      fetchData();
    } catch (error) {
      console.error('Failed to delete content plan:', error);
      toast.error('Could not delete the plan. Please try again.');
    } finally {
      setDeletingPlan(false);
    }
  };

  /** Short local time for a plan, e.g. "9:00 AM". */
  const planTime = (plannedDate: string) =>
    new Date(plannedDate).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  /** One step back or forward, in whatever unit the current view counts in. */
  const step = (direction: -1 | 1) => {
    const next = new Date(currentDate);
    if (view === 'day') next.setDate(next.getDate() + direction);
    else if (view === 'week') next.setDate(next.getDate() + 7 * direction);
    else next.setMonth(next.getMonth() + direction, 1);
    setCurrentDate(next);
  };

  const goToToday = () => {
    setCurrentDate(orgNow());
  };

  const weekStart = startOfWeek(currentDate);
  const weekDays = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(weekStart);
    day.setDate(weekStart.getDate() + index);
    return day;
  });

  const visibleDays = view === 'day' ? [new Date(currentDate)] : weekDays;

  const isToday = (date: Date) => date.toDateString() === orgNow().toDateString();

  /** The label above the grid, in the unit the view counts in. */
  const rangeLabel = (() => {
    if (view === 'day') {
      return currentDate.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });
    }
    if (view === 'month') {
      return currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    }
    const end = weekDays[6];
    const sameMonth = weekStart.getMonth() === end.getMonth();
    return sameMonth
      ? weekStart.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
      : `${weekStart.toLocaleDateString('en-US', { month: 'short' })} – ${end.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}`;
  })();

  /** The reader's own timezone, shown so a posting time is never ambiguous. */
  const timezoneLabel = orgTimezone.split('/').pop()?.replace(/_/g, ' ');

  const matchesPlatform = (platforms: string[] = []) =>
    !platformFilter || platforms.includes(platformFilter);

  const matchesCategory = (post: ScheduledPost) =>
    !categoryFilter || post.category?.id === categoryFilter;

  /**
   * Every category with something on the calendar right now. Built from what is
   * on screen rather than fetched, so the filter can only ever offer choices
   * that would actually change what is shown.
   */
  const categoriesOnCalendar = Array.from(
    new Map(
      scheduledPosts
        .filter((post) => post.category)
        .map((post) => [post.category!.id, post.category!]),
    ).values(),
  ).sort((a, b) => a.name.localeCompare(b.name));

  /** Scheduled posts on one day, in the hour they go out, filtered by platform. */
  const postsInHour = (date: Date, hour: number) =>
    getPostsForDate(date)
      .filter((post) => new Date(post.scheduledFor).getHours() === hour)
      .filter((post) => matchesPlatform(post.platforms))
      .filter(matchesCategory);

  /** Planned slots landing in one hour of one day. */
  const plansInHour = (date: Date, hour: number) =>
    getPlansForDate(date)
      .filter((plan) => new Date(plan.plannedDate).getHours() === hour)
      .filter((plan) => matchesPlatform(plan.platforms));

  const { daysInMonth, startingDayOfWeek } = getDaysInMonth(currentDate);

  const handleDateClick = (day: number) => {
    const clickedDate = new Date(currentDate.getFullYear(), currentDate.getMonth(), day);
    setSelectedDate(clickedDate);
    setDialogOpen(true);
  };

  const handlePlanContentClick = () => {
    // Default to the next full hour today: the field now carries a time, and a plan at
    // 00:00 is never what someone means.
    const start = orgNow();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + 1);
    const localValue = new Date(start.getTime() - start.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);

    // Opening a fresh plan must clear anything left from editing one.
    setEditingPlanId(null);
    setPlanForm({
      title: '',
      description: '',
      plannedDate: localValue,
      frequency: 'once',
      clientId: '',
      platforms: [],
      selectedDays: [],
      selectedMonthDates: [],
      endDate: '',
    });
    setPlanDialogOpen(true);
  };

  const timeLabel = (value: string | Date) =>
    new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  /** Platform logos for a post or plan, kept small so the title gets the room. */
  const platformIcons = (platforms: string[] = [], size = 13) =>
    platforms.slice(0, 3).map((platform) => (
      <PlatformIcon
        key={platform}
        platform={platform}
        sx={{ fontSize: size, color: getPlatformColor(platform) }}
      />
    ));

  const now = orgNow();
  // Blank cells after the last day, so the month grid ends on a full row.
  const trailingCells = (7 - ((startingDayOfWeek + daysInMonth) % 7)) % 7;

  return (
    <>
      <div className="w-full">
        <div className="mb-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Calendar</h1>
              <HelpButton topic="scheduling" />
            </div>
            {canPlan && (
              <Button variant="primary" icon={<AddIcon fontSize="small" />} onClick={handlePlanContentClick}>
                Plan content
              </Button>
            )}
          </div>

          <Tabs
            className="mb-4"
            value={String(activeTab)}
            onChange={(id) => setActiveTab(Number(id))}
            items={[
              { id: '0', label: 'Calendar' },
              {
                id: '1',
                label: `Plans${contentPlans.length ? ` (${contentPlans.length})` : ''}`,
              },
            ]}
          />

          {activeTab === 0 && (
            <>
              {/* Toolbar: where in time on the left, what is drawn on the right. */}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={goToToday}>
                  Today
                </Button>
                <div className="flex">
                  <IconButton label="Previous" onClick={() => step(-1)}>
                    <ChevronLeft fontSize="small" />
                  </IconButton>
                  <IconButton label="Next" onClick={() => step(1)}>
                    <ChevronRight fontSize="small" />
                  </IconButton>
                </div>
                <h2 className="text-lg font-semibold text-text">{rangeLabel}</h2>
                <span className="text-xs text-text-subtle">{timezoneLabel}</span>

                <div className="flex-1" />

                <Select
                  aria-label="Platform"
                  fieldClassName="w-[150px]"
                  value={platformFilter}
                  onChange={(e) => setPlatformFilter(e.target.value)}
                >
                  <option value="">All platforms</option>
                  {connectedPlatforms.map((platform) => (
                    <option key={platform.id} value={platform.id}>
                      {platform.name}
                    </option>
                  ))}
                </Select>

                {categoriesOnCalendar.length > 0 && (
                  <Select
                    aria-label="Category"
                    fieldClassName="w-[160px]"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                  >
                    <option value="">All categories</option>
                    {categoriesOnCalendar.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </Select>
                )}

                {/* A panel toggle, so it looks like the other toolbar buttons rather
                    than a main action. */}
                <Button
                  size="sm"
                  aria-pressed={showUndated}
                  onClick={() => setShowUndated((current) => !current)}
                >
                  Unscheduled{undatedPosts.length ? ` · ${undatedPosts.length}` : ''}
                </Button>

                <SegmentedControl
                  value={view}
                  onChange={setView}
                  options={[
                    { value: 'day', label: 'Day' },
                    { value: 'week', label: 'Week' },
                    { value: 'month', label: 'Month' },
                  ]}
                />
              </div>

              {/* Grid + the undated rail beside it */}
              <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1">
                  {view !== 'month' && (
                    <div className="overflow-hidden rounded-xl border border-border bg-surface">
                      {/* Day headings, frozen above the scrolling hours */}
                      <div className="flex border-b border-border">
                        <div className="w-14 shrink-0" />
                        {visibleDays.map((day) => (
                          <div
                            key={day.toISOString()}
                            className="min-w-0 flex-1 basis-0 border-l border-border py-2 text-center"
                          >
                            <p
                              className={cn(
                                'text-[11px] font-medium uppercase tracking-wide',
                                isToday(day) ? 'text-brand' : 'text-text-muted',
                              )}
                            >
                              {day.toLocaleDateString('en-US', { weekday: 'short' })}
                            </p>
                            <p
                              className={cn(
                                'mx-auto mt-0.5 flex size-8 items-center justify-center rounded-full text-base font-semibold',
                                isToday(day) ? 'bg-brand text-surface' : 'text-text',
                              )}
                            >
                              {day.getDate()}
                            </p>
                          </div>
                        ))}
                      </div>

                      {/* Hours. Scrolled to the working day rather than to midnight. */}
                      <div
                        className="max-h-[calc(100vh-280px)] overflow-y-auto"
                        ref={(node: HTMLDivElement | null) => {
                          if (node && node.scrollTop === 0) node.scrollTop = 8 * HOUR_HEIGHT;
                        }}
                      >
                        {HOURS.map((hour) => (
                          <div key={hour} className="flex" style={{ minHeight: HOUR_HEIGHT }}>
                            <div className="w-14 shrink-0 pr-2 pt-1 text-right text-[11px] text-text-subtle">
                              {hourLabel(hour)}
                            </div>

                            {visibleDays.map((day) => {
                              const posts = postsInHour(day, hour);
                              const plans = plansInHour(day, hour);
                              const categorySlots = categorySlotsInHour(day, hour);
                              // The red "now" line, only in the current hour of today.
                              const nowHere = isToday(day) && now.getHours() === hour;

                              return (
                                <div
                                  key={`${day.toISOString()}-${hour}`}
                                  onClick={() => {
                                    const slot = new Date(day);
                                    slot.setHours(hour, 0, 0, 0);
                                    setSelectedDate(slot);
                                    setDialogOpen(true);
                                  }}
                                  // basis-0 + min-w-0: every column the same width, so a
                                  // long title cannot push its column out of line with
                                  // the day headings. Past hours are not shaded; the red
                                  // "now" line already says where the present is.
                                  className="relative min-w-0 flex-1 basis-0 cursor-pointer space-y-1 border-l border-t border-border p-1 transition-colors hover:bg-surface-muted"
                                >
                                  {nowHere && (
                                    <div
                                      className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-danger"
                                      style={{ top: `${(now.getMinutes() / 60) * 100}%` }}
                                    >
                                      <span className="absolute -left-1 -top-[5px] size-2 rounded-full bg-danger" />
                                    </div>
                                  )}

                                  {posts.map((post) => (
                                    <div
                                      key={post.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        router.push(`/posts/${post.id}`);
                                      }}
                                      title={
                                        post.category
                                          ? `From the ${post.category.name} queue`
                                          : undefined
                                      }
                                      // The category's own colour down the edge; a
                                      // hand-dated post uses the brand colour.
                                      className="rounded-md border-l-[3px] border-brand bg-brand/10 px-1.5 py-1 transition-colors hover:bg-brand/20"
                                      style={
                                        post.category?.color
                                          ? { borderLeftColor: post.category.color }
                                          : undefined
                                      }
                                    >
                                      <div className="flex items-center gap-1">
                                        <span className="text-[11px] font-semibold text-text">
                                          {timeLabel(post.scheduledFor)}
                                        </span>
                                        <span className="ml-auto flex items-center gap-0.5">
                                          {platformIcons(post.platforms)}
                                        </span>
                                      </div>
                                      <p className="line-clamp-2 text-xs text-text">
                                        {postTitle(post.title) || post.content}
                                      </p>
                                    </div>
                                  ))}

                                  {plans.map((plan) => (
                                    <div
                                      key={plan.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        setViewingPlan(plan);
                                      }}
                                      className="rounded-md border border-dashed border-warning bg-warning-surface px-1.5 py-1"
                                    >
                                      <p className="truncate text-xs font-semibold text-text">
                                        {plan.title || 'Planned'}
                                      </p>
                                      <p className="text-[11px] text-text-muted">
                                        {planTime(plan.plannedDate)} · planned
                                      </p>
                                    </div>
                                  ))}

                                  {/* A category's standing rhythm. Drawn apart from
                                      plans: a plan is a date somebody chose, a category
                                      slot keeps coming round until it is turned off. */}
                                  {categorySlots.map(({ category, slot, when }) => (
                                    <div
                                      key={slot.id}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        if (canAccessPage('categories')) router.push('/categories');
                                      }}
                                      title={`Open slot in the ${category.name} queue`}
                                      className="flex items-center gap-1.5 rounded-md border border-dashed border-border px-1.5 py-1"
                                    >
                                      <span
                                        className="size-2 shrink-0 rounded-full"
                                        style={{ background: category.color || undefined }}
                                      />
                                      <span className="truncate text-[11px] text-text-muted">
                                        {timeLabel(when)} · {category.name}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {view === 'month' && (
                    <div className="overflow-hidden rounded-xl border border-border bg-surface">
                      <div className="grid grid-cols-7 border-b border-border">
                        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
                          <p
                            key={day}
                            className="py-2 text-center text-[11px] font-medium uppercase tracking-wide text-text-muted"
                          >
                            {day}
                          </p>
                        ))}
                      </div>

                      {/* gap-px over a border-coloured background draws hairline cell
                          borders without doubling them up where cells meet. */}
                      <div className="grid grid-cols-7 gap-px bg-border">
                        {Array.from({ length: startingDayOfWeek }).map((_, index) => (
                          <div key={`empty-${index}`} className="min-h-[112px] bg-surface-sunken" />
                        ))}

                        {Array.from({ length: daysInMonth }).map((_, index) => {
                          const day = index + 1;
                          const date = new Date(
                            currentDate.getFullYear(),
                            currentDate.getMonth(),
                            day,
                          );
                          // Month view honours the same two filters as the day and week
                          // views; filtering in one place and not the others is how a
                          // calendar starts disagreeing with itself.
                          const postsForDay = getPostsForDate(date)
                            .filter((post) => matchesPlatform(post.platforms))
                            .filter(matchesCategory);
                          const unfulfilled = getPlansForDate(date).filter((p) => !p.isFulfilled);
                          const today = isToday(date);
                          const shown = 3;
                          const hidden = postsForDay.length + unfulfilled.length - shown;

                          return (
                            <div
                              key={day}
                              onClick={() => handleDateClick(day)}
                              className="min-h-[112px] cursor-pointer bg-surface p-1.5 transition-colors hover:bg-surface-muted"
                            >
                              <span
                                className={cn(
                                  'mb-1 flex size-6 items-center justify-center rounded-full text-xs font-semibold',
                                  today ? 'bg-brand text-surface' : 'text-text',
                                )}
                              >
                                {day}
                              </span>

                              <div className="space-y-0.5">
                                {unfulfilled.slice(0, shown).map((plan) => (
                                  <button
                                    key={plan.id}
                                    type="button"
                                    title={[
                                      plan.title || 'Planned content',
                                      plan.client && (plan.client.companyName || plan.client.name),
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                    onClick={(e) => {
                                      // The day cell behind this opens the posts dialog.
                                      e.stopPropagation();
                                      setViewingPlan(plan);
                                    }}
                                    className="flex w-full items-center gap-1 truncate rounded border border-dashed border-warning bg-warning-surface px-1 py-0.5 text-left text-[11px] text-text"
                                  >
                                    <span className="shrink-0 font-semibold">
                                      {planTime(plan.plannedDate)}
                                    </span>
                                    <span className="truncate">{plan.title || 'Planned'}</span>
                                  </button>
                                ))}

                                {postsForDay
                                  .slice(0, Math.max(0, shown - unfulfilled.length))
                                  .map((post) => (
                                    <button
                                      key={post.id}
                                      type="button"
                                      title={[
                                        postTitle(post.title) || post.content,
                                        post.category && `from the ${post.category.name} queue`,
                                        post.client && (post.client.companyName || post.client.name),
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        router.push(`/posts/${post.id}`);
                                      }}
                                      className="flex w-full items-center gap-1 truncate rounded px-1 py-0.5 text-left text-[11px] text-text hover:bg-brand/10"
                                    >
                                      <span
                                        className="size-1.5 shrink-0 rounded-full bg-brand"
                                        style={
                                          post.category?.color
                                            ? { background: post.category.color }
                                            : undefined
                                        }
                                      />
                                      <span className="shrink-0 text-text-muted">
                                        {timeLabel(post.scheduledFor)}
                                      </span>
                                      <span className="truncate">{postTitle(post.title) || post.content}</span>
                                    </button>
                                  ))}

                                {hidden > 0 && (
                                  <p className="px-1 text-[11px] font-medium text-text-muted">
                                    +{hidden} more
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {Array.from({ length: trailingCells }).map((_, index) => (
                          <div key={`tail-${index}`} className="min-h-[112px] bg-surface-sunken" />
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Undated drafts, the rail kept beside the grid */}
                {showUndated && (
                  <aside className="max-h-[calc(100vh-240px)] w-[260px] shrink-0 overflow-y-auto rounded-xl border border-border bg-surface p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <p className="text-sm font-semibold text-text">
                        Unscheduled
                        {undatedPosts.length > 0 && (
                          <span className="ml-1.5 font-normal text-text-muted">
                            {undatedPosts.length}
                          </span>
                        )}
                      </p>
                      <IconButton label="Hide unscheduled" onClick={() => setShowUndated(false)}>
                        <ChevronRight fontSize="small" />
                      </IconButton>
                    </div>

                    {undatedPosts.length === 0 ? (
                      <p className="py-6 text-center text-xs text-text-muted">
                        Drafts and approvals without a scheduled date appear here.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {undatedPosts.map((post) => (
                          <div
                            key={post.id}
                            onClick={() => router.push(`/posts/${post.id}`)}
                            className="cursor-pointer rounded-lg border border-border p-2.5 transition-colors hover:border-border-strong hover:bg-surface-muted"
                          >
                            <div className="mb-1 flex gap-1">{platformIcons(post.platforms, 14)}</div>
                            <p className="line-clamp-3 text-xs text-text">
                              {postTitle(post.title) || post.content}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </aside>
                )}
              </div>

              <section className="mt-6 rounded-xl border border-border bg-surface p-4 sm:p-5">
                <h2 className="mb-3 text-base font-semibold text-text">Coming up</h2>
                {(() => {
                  const upcoming = getUpcoming();

                  if (upcoming.length === 0) {
                    return (
                      <p className="text-sm text-text-muted">
                        Nothing scheduled or planned for the next 60 days.
                      </p>
                    );
                  }

                  return (
                    <ul className="divide-y divide-border">
                      {upcoming.map((entry) => (
                        <li key={entry.key} className="flex items-center gap-3 py-2.5">
                          {/* A date block, so the list scans by day like the grid does. */}
                          <div className="w-11 shrink-0 rounded-lg bg-surface-sunken py-1 text-center">
                            <p className="text-[10px] font-medium uppercase text-text-muted">
                              {entry.when.toLocaleDateString([], { month: 'short' })}
                            </p>
                            <p className="text-base font-semibold leading-tight text-text">
                              {entry.when.getDate()}
                            </p>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-text">{entry.title}</p>
                            <p className="truncate text-xs text-text-muted">
                              {entry.when.toLocaleString([], {
                                weekday: 'short',
                                hour: 'numeric',
                                minute: '2-digit',
                              })}
                              {entry.client &&
                                ` · ${entry.client.companyName || entry.client.name}`}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {platformIcons(entry.platforms, 16)}
                          </div>
                          <Badge tone={entry.kind === 'scheduled' ? 'success' : 'warning'}>
                            {entry.kind === 'scheduled' ? 'Scheduled' : 'Planned'}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  );
                })()}
              </section>
            </>
          )}

          {activeTab === 1 && (
            <section className="rounded-xl border border-border bg-surface p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-text">Content Plans</h2>
                  <p className="text-sm text-text-muted">
                    Slots you have planned. Fill one from the composer to mark it done.
                  </p>
                </div>
                {canPlan && (
                  <Button icon={<AddIcon fontSize="small" />} onClick={handlePlanContentClick}>
                    Plan content
                  </Button>
                )}
              </div>

              {contentPlans.length === 0 ? (
                <p className="py-8 text-center text-text-muted">
                  No content plans yet. Plan one to block out a slot before the post exists.
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {[...contentPlans]
                    .sort(
                      (a, b) =>
                        new Date(a.plannedDate).getTime() - new Date(b.plannedDate).getTime(),
                    )
                    .map((plan) => (
                      <li key={plan.id} className="flex items-start gap-4 py-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-text">{plan.title || 'Planned content'}</span>
                            {plan.isFulfilled ? (
                              <Badge tone="success">Fulfilled</Badge>
                            ) : (
                              <Badge tone="warning">Open</Badge>
                            )}
                            {plan.frequency !== 'once' && <Badge>{plan.frequency}</Badge>}
                          </div>
                          <p className="text-sm text-text-muted">
                            {new Date(plan.plannedDate).toLocaleString([], {
                              weekday: 'short',
                              day: 'numeric',
                              month: 'short',
                              hour: 'numeric',
                              minute: '2-digit',
                            })}
                            {plan.frequency !== 'once' && ' · repeats at this time'}
                            {plan.client &&
                              ` · ${plan.client.companyName || plan.client.name}`}
                          </p>
                          {plan.description && (
                            <p className="mt-1 text-sm text-text-muted">{plan.description}</p>
                          )}
                          <div className="mt-2 flex flex-wrap gap-1">
                            {(plan.platforms || []).map((platform: string) => (
                              <Badge key={platform}>
                                <PlatformIcon
                                  platform={platform}
                                  sx={{ fontSize: 14, color: getPlatformColor(platform) }}
                                />
                                {getPlatformName(platform)}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <Button size="sm" onClick={() => setViewingPlan(plan)}>
                          View
                        </Button>
                      </li>
                    ))}
                </ul>
              )}
            </section>
          )}
        </div>

        {/* Content plan details */}
        <Modal
          open={!!viewingPlan}
          onClose={() => setViewingPlan(null)}
          size="md"
          title={
            viewingPlan ? (
              <span className="flex flex-wrap items-center gap-2">
                {viewingPlan.title || 'Planned content'}
                {viewingPlan.isFulfilled ? (
                  <Badge tone="success">Fulfilled</Badge>
                ) : (
                  <Badge tone="warning">Open</Badge>
                )}
              </span>
            ) : undefined
          }
          footer={
            viewingPlan ? (
              <>
                <Button onClick={() => setViewingPlan(null)}>Close</Button>
                {canEditPlans && !viewingPlan.isFulfilled && (
                  <Button
                    onClick={() => {
                      const plan = viewingPlan;
                      setViewingPlan(null);
                      handleEditPlan(plan);
                    }}
                  >
                    Edit
                  </Button>
                )}
                {!viewingPlan.isFulfilled && canCreatePosts && (
                  <Button
                    variant="primary"
                    onClick={() => router.push(`/posts/create?planId=${viewingPlan.id}`)}
                  >
                    Create the post
                  </Button>
                )}
              </>
            ) : undefined
          }
        >
          {viewingPlan && (
            <div className="flex flex-col gap-4">
              <div>
                <p className="text-xs text-text-muted">When</p>
                <p className="text-text">
                  {new Date(viewingPlan.plannedDate).toLocaleString([], {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </p>
                <p className="text-xs text-text-subtle">{zoneLabel(orgTimezone)}</p>
                {viewingPlan.isFulfilled && (
                  <p className="mt-2 text-sm text-text-muted">
                    This plan already has a post, so it can&apos;t be edited. You can still view it.
                  </p>
                )}
                {viewingPlan.frequency !== 'once' && (
                  <p className="text-sm text-text-muted">
                    Repeats {viewingPlan.frequency} at this time
                    {viewingPlan.endDate
                      ? ` until ${new Date(viewingPlan.endDate).toLocaleDateString()}`
                      : ''}
                  </p>
                )}
              </div>

              <div>
                <p className="text-xs text-text-muted">Description</p>
                <p className="whitespace-pre-wrap text-text">
                  {viewingPlan.description || 'No description'}
                </p>
              </div>

              <div>
                <p className="text-xs text-text-muted">Platforms</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {(viewingPlan.platforms || []).length === 0 ? (
                    <p className="text-sm text-text-muted">No channels chosen</p>
                  ) : (
                    viewingPlan.platforms.map((platform: string) => (
                      <Badge key={platform}>
                        <PlatformIcon
                          platform={platform}
                          sx={{ fontSize: 14, color: getPlatformColor(platform) }}
                        />
                        {getPlatformName(platform)}
                      </Badge>
                    ))
                  )}
                </div>
              </div>

              {viewingPlan.client && (
                <div>
                  <p className="text-xs text-text-muted">Client</p>
                  <p className="text-text">
                    {viewingPlan.client.companyName || viewingPlan.client.name}
                  </p>
                </div>
              )}
            </div>
          )}
        </Modal>

        {/* Schedule Post Dialog */}
        <Modal
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          size="md"
          title={
            selectedDate
              ? `Posts for ${selectedDate.toLocaleDateString()}`
              : 'Schedule New Post'
          }
          footer={
            <>
              <Button onClick={() => setDialogOpen(false)}>Close</Button>
              {/* It used to only close the dialog. */}
              {canCreatePosts && (
                <Button variant="primary" onClick={() => router.push('/posts/create')}>
                  Create post
                </Button>
              )}
            </>
          }
        >
          {selectedDate && (
            <ul className="divide-y divide-border">
              {getPostsForDate(selectedDate).map((post) => (
                <li key={post.id} className="py-3">
                  <p className="text-text">{postTitle(post.title) || post.content}</p>
                  {post.client && (
                    <p className="text-sm text-text-muted">
                      {post.client.companyName || post.client.name}
                    </p>
                  )}
                  <p className="text-sm text-text-muted">
                    {new Date(post.scheduledFor).toLocaleTimeString()}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {post.platforms.map((platform) => (
                      <Badge key={platform}>{platform}</Badge>
                    ))}
                  </div>
                </li>
              ))}
              {getPostsForDate(selectedDate).length === 0 && (
                <li className="py-3 text-text-muted">No posts scheduled for this date</li>
              )}
            </ul>
          )}
        </Modal>

        {/* Content Plan Dialog */}
        <Modal
          open={planDialogOpen}
          onClose={() => setPlanDialogOpen(false)}
          size="md"
          title={`📅 ${editingPlanId ? 'Edit Plan' : 'Plan Content'}`}
          footer={
            <>
              {editingPlanId && mayDeletePlan(contentPlans.find((p: any) => p.id === editingPlanId)) && (
                <Button
                  variant="danger"
                  className="mr-auto"
                  loading={deletingPlan}
                  disabled={deletingPlan || savingPlan}
                  onClick={handleDeletePlan}
                >
                  Delete
                </Button>
              )}
              <Button
                onClick={() => {
                  setPlanDialogOpen(false);
                  setEditingPlanId(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={handleCreatePlan}
                loading={savingPlan}
                disabled={!planForm.plannedDate}
              >
                {savingPlan
                  ? editingPlanId
                    ? 'Saving…'
                    : 'Creating…'
                  : editingPlanId
                    ? 'Save changes'
                    : 'Create plan'}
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
                contentPlans.find((plan) => plan.id === editingPlanId)?.isFulfilled
                  ? 'This plan already has a post. Changing the time here moves that post too, unless it has already been published.'
                  : `When this post should go out, in ${zoneLabel(orgTimezone)}.`
              }
            />
            <Select
              label="Client (Optional)"
              value={planForm.clientId}
              onChange={(e) => setPlanForm({ ...planForm, clientId: e.target.value })}
            >
              <option value="">None</option>
              {clients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.companyName || client.name}
                </option>
              ))}
            </Select>

            {/* The channels this plan is for. Typing platform names freehand meant a
                plan could name a channel the organization has never connected, and the
                spelling had to match for anything downstream to use it. */}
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
                          {accountCount} connected{' '}
                          {accountCount === 1 ? 'account' : 'accounts'}
                        </span>
                      </span>
                    }
                  />
                ))}
              </div>
              <p className="mt-2 text-xs text-text-muted">
                {connectedPlatforms.length === 0
                  ? 'No channels connected yet — connect one from Social Accounts.'
                  : 'Which channels this plan is for.'}
              </p>
            </div>
          </div>
        </Modal>
      </div>
    </>
  );
}
