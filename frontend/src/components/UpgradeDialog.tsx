'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { Alert, Badge, Button, Modal, ProgressBar } from '@/components/ui';
import {
  Upgrade as UpgradeIcon,
  Check as CheckIcon,
  TrendingUp as TrendingUpIcon,
} from '@/components/icons';
import { PlanLimits } from '@/config/planLimits';

interface UpgradeDialogProps {
  open: boolean;
  onClose: () => void;
  limitType: 'social_accounts' | 'posts' | 'users' | 'clients';
  currentUsage: number;
  limit: number;
  /** Next plan up, resolved from the backend plans table. Null when on the top plan. */
  nextPlan: PlanLimits | null;
}

export default function UpgradeDialog({
  open,
  onClose,
  limitType,
  currentUsage,
  limit,
  nextPlan,
}: UpgradeDialogProps) {
  const router = useRouter();

  const getLimitTypeLabel = () => {
    switch (limitType) {
      case 'social_accounts':
        return 'social accounts';
      case 'posts':
        return 'posts per month';
      case 'users':
        return 'team members';
      case 'clients':
        return 'clients';
      default:
        return 'items';
    }
  };

  const getNextPlanLimit = () => {
    if (!nextPlan) return null;

    switch (limitType) {
      case 'social_accounts':
        return nextPlan.maxSocialAccounts === -1 ? 'Unlimited' : nextPlan.maxSocialAccounts;
      case 'posts':
        return nextPlan.maxPostsPerMonth === -1 ? 'Unlimited' : nextPlan.maxPostsPerMonth;
      case 'users':
        return nextPlan.maxUsers === -1 ? 'Unlimited' : nextPlan.maxUsers;
      case 'clients':
        return nextPlan.maxClients === -1 ? 'Unlimited' : nextPlan.maxClients;
      default:
        return null;
    }
  };

  const nextPlanFeatures = nextPlan
    ? [
        limitType === 'social_accounts' &&
          `Up to ${getNextPlanLimit()} social accounts`,
        limitType === 'posts' &&
          `${getNextPlanLimit()} posts per month`,
        limitType === 'users' &&
          `Up to ${getNextPlanLimit()} team members`,
        limitType === 'clients' &&
          `Up to ${getNextPlanLimit()} clients`,
        nextPlan.hasAdvancedAnalytics && 'Advanced analytics',
        nextPlan.hasApiAccess && 'API access',
        nextPlan.hasApprovalWorkflows && 'Approval workflows',
        nextPlan.hasPrioritySupport && 'Priority support',
        nextPlan.hasWhiteLabel && 'White-label options',
      ].filter(Boolean)
    : [];

  const handleUpgrade = () => {
    router.push('/billing?action=upgrade');
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Upgrade your plan"
      description="Unlock more features and capacity"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Maybe later
          </Button>
          {nextPlan ? (
            <Button onClick={handleUpgrade}>
              <UpgradeIcon fontSize="small" />
              Upgrade now
            </Button>
          ) : (
            <Button
              onClick={() => {
                router.push('/contact');
                onClose();
              }}
            >
              Contact sales
            </Button>
          )}
        </>
      }
    >
      <Alert tone="info" className="mb-4">
        You have reached your limit of {limit} {getLimitTypeLabel()} on your current plan.
      </Alert>

      <div className="mb-6">
        <p className="mb-2 text-text-muted">
          Current usage:{' '}
          <strong className="text-text">
            {currentUsage} / {limit}
          </strong>{' '}
          {getLimitTypeLabel()}
        </p>
        {/* The bar was a hand-built pair of divs with a grey-200 track, which
            stayed pale in dark mode. */}
        <ProgressBar value={Math.min(100, (currentUsage / limit) * 100)} tone="danger" />
      </div>

      {nextPlan ? (
        <div>
          <div className="mb-3 flex items-center gap-2">
            <TrendingUpIcon fontSize="small" className="text-brand" />
            <h3 className="text-base font-semibold text-text">Upgrade to {nextPlan.name}</h3>
            <Badge tone="info">Recommended</Badge>
          </div>

          <ul className="space-y-1.5">
            {nextPlanFeatures.map((feature, index) => (
              <li key={index} className="flex items-start gap-2 text-text">
                <CheckIcon fontSize="small" className="mt-0.5 shrink-0 text-success" />
                {feature}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Alert tone="warning">
          You are already on the highest plan. Contact sales for custom options.
        </Alert>
      )}
    </Modal>
  );
}
