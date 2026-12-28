'use client';

import React from 'react';
import { usePermissions } from '@/hooks/usePermissions';

interface CanAccessProps {
  children: React.ReactNode;
  permission?: string; // Format: "resource:action"
  resource?: string;
  action?: string;
  fallback?: React.ReactNode;
}

/**
 * Component to conditionally render content based on user permissions
 *
 * @example
 * <CanAccess permission="posts:write">
 *   <Button>Create Post</Button>
 * </CanAccess>
 *
 * @example
 * <CanAccess resource="posts" action="delete">
 *   <IconButton><DeleteIcon /></IconButton>
 * </CanAccess>
 *
 * @example
 * <CanAccess
 *   permission="posts:write"
 *   fallback={<Typography>You don't have permission to create posts</Typography>}
 * >
 *   <Button>Create Post</Button>
 * </CanAccess>
 */
export function CanAccess({
  children,
  permission,
  resource,
  action,
  fallback = null,
}: CanAccessProps) {
  const { hasPermission, loading } = usePermissions();

  if (loading) {
    return null; // or return a skeleton/loader if needed
  }

  let hasAccess = false;

  if (permission) {
    const [res, act] = permission.split(':');
    hasAccess = hasPermission(res, act);
  } else if (resource && action) {
    hasAccess = hasPermission(resource, action);
  }

  if (!hasAccess) {
    return <>{fallback}</>;
  }

  return <>{children}</>;
}
