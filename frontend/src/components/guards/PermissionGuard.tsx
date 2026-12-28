'use client';

import React, { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { Button, Card, CardBody, Loading } from '@/components/ui';
import { Block as BlockIcon } from '@/components/icons';
import { getUser } from '@/services/auth';
import api from '@/services/api';

interface PermissionGuardProps {
  children: React.ReactNode;
  requiredRole?: string[];
  requiredPermission?: string[];
}

export default function PermissionGuard({
  children,
  requiredRole,
  requiredPermission,
}: PermissionGuardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const checkPermission = async () => {
      const user = getUser();

      if (!user) {
        router.push('/login');
        return;
      }

      const userRole = user.role?.toLowerCase();

      // Check role-based access FIRST so a tenant org `admin` can never bypass
      // a `super_admin` (platform-owner) requirement.
      if (requiredRole && requiredRole.length > 0) {
        const hasRole = requiredRole.some(role => role.toLowerCase() === userRole);

        if (!hasRole) {
          setHasPermission(false);
          setLoading(false);
          return;
        }
      }

      // Organization admins have all workspace permissions (once requiredRole passed)
      if (userRole === 'admin' || userRole === 'super_admin') {
        setHasPermission(true);
        setLoading(false);
        return;
      }

      // Check permission-based access
      if (requiredPermission && requiredPermission.length > 0) {
        try {
          const response = await api.getUserPermissions();
          const userPermissions = response.data.permissions || [];

          const hasAllPermissions = requiredPermission.every(perm =>
            userPermissions.includes(perm)
          );

          setHasPermission(hasAllPermissions);
        } catch (error) {
          console.error('Failed to check permissions:', error);
          setHasPermission(false);
        }
      } else {
        // No specific permissions required, just role check passed
        setHasPermission(true);
      }

      setLoading(false);
    };

    checkPermission();
  }, [pathname, requiredRole, requiredPermission, router]);

  if (loading) {
    return <Loading label="Checking permissions…" />;
  }

  if (hasPermission === false) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Card className="max-w-md text-center">
          <CardBody>
            <BlockIcon className="mb-4 text-danger" style={{ fontSize: 64 }} />
            <h2 className="mb-2 text-xl font-semibold text-text">Access denied</h2>
            <p className="mb-6 text-text-muted">
              You do not have permission to view this page. Contact your administrator if you
              believe this is a mistake.
            </p>
            <Button onClick={() => router.push('/dashboard')}>Go to dashboard</Button>
          </CardBody>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}