import React from 'react';
import {
  Cancel as CancelIcon,
  CheckCircle as CheckCircleIcon,
  FiberManualRecord as OpenIcon,
  HourglassEmpty as AppliedIcon,
  Star as ShortlistedIcon,
  Undo as WithdrawnIcon,
} from '@/components/icons';

export type BriefStatus = 'open' | 'filled' | 'closed';
export type ApplicationStatus = 'applied' | 'shortlisted' | 'accepted' | 'declined' | 'withdrawn' | 'cancelled';
type BadgeTone = 'success' | 'info' | 'danger' | 'warning' | 'neutral';

export const BRIEF_STATUS_ICON: Record<BriefStatus, React.ElementType> = {
  open: OpenIcon,
  filled: CheckCircleIcon,
  closed: CancelIcon,
};

export const BRIEF_STATUS_TONE: Record<BriefStatus, BadgeTone> = {
  open: 'success',
  filled: 'info',
  closed: 'danger',
};

export const APPLICATION_STATUS_ICON: Record<ApplicationStatus, React.ElementType> = {
  applied: AppliedIcon,
  shortlisted: ShortlistedIcon,
  accepted: CheckCircleIcon,
  declined: CancelIcon,
  withdrawn: WithdrawnIcon,
  cancelled: CancelIcon,
};

export const APPLICATION_STATUS_TONE: Record<ApplicationStatus, BadgeTone> = {
  applied: 'warning',
  shortlisted: 'info',
  accepted: 'success',
  declined: 'danger',
  withdrawn: 'neutral',
  cancelled: 'neutral',
};

export const capitalize = (value: string) => value[0].toUpperCase() + value.slice(1);
