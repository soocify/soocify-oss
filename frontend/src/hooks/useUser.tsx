'use client';

import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { getUser, getSession, updateUser } from '@/services/auth';
import { fetchMe, fetchOrganization, invalidateIdentity } from '@/services/identity';
import { User, Organization, UserRole } from '@/types/auth';
import { usePathname } from 'next/navigation';

interface UserContextType {
  user: User | null;
  loading: boolean;
  error: string | null;
  refreshUser: () => Promise<void>;
}

const UserContext = createContext<UserContextType>({
  user: null,
  loading: true,
  error: null,
  refreshUser: async () => {},
});

// Public paths that don't require user data
const PUBLIC_PATHS = ['/', '/login', '/register', '/pricing', '/features', '/terms', '/privacy', '/about', '/contact', '/blog'];

export function UserProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pathname = usePathname();

  const fetchUser = async () => {
    try {
      setLoading(true);

      // Check if we're on a public page
      const isPublicPage = PUBLIC_PATHS.some(path =>
        pathname === path || pathname?.startsWith(path + '/')
      );

      // Check if user has a token
      const hasToken = !!getSession();

      // Skip fetching user data if on public page and no token
      if (isPublicPage && !hasToken) {
        setUser(null);
        setLoading(false);
        return;
      }

      const storedUser = getUser();

      // Try to fetch fresh user data from API if we have a token
      if (hasToken) {
        try {
          // Both go through the shared cache, so the shell and the screens
          // below it reuse this request instead of repeating it.
          const [userData, organization] = await Promise.all([
            fetchMe(),
            fetchOrganization(),
          ]);
          userData.organization = organization;

          setUser(userData);
          // Keep the stored copy's subscription state current: the next page load
          // reads it before this request returns (see useTrialCheck).
          if (storedUser) updateUser({ ...storedUser, organization });
        } catch (apiErr: any) {
          // If API call fails, fall back to stored user
          if (apiErr.response?.status === 401) {
            // Not authenticated - only set error if NOT on public page
            setUser(null);
            if (!isPublicPage) {
              setError('Not authenticated');
            }
          } else if (storedUser) {
            // Use stored user as fallback
            setUser(storedUser);
          } else {
            // No user data available
            setUser(null);
          }
        }
      } else {
        // No token, use stored user if available
        setUser(storedUser);
      }
    } catch (err: any) {
      console.error('Failed to fetch user:', err);
      setUser(null);
      setError('Failed to load user data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const hasToken = !!getSession();
    if (!user && hasToken) {
      fetchUser();
    } else if (user && !hasToken) {
      setUser(null);
      setLoading(false);
    } else if (!user && !hasToken) {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const refreshUser = async () => {
    // Explicitly asking for fresh data, so drop the cached answer first.
    invalidateIdentity();
    await fetchUser();
  };

  return (
    <UserContext.Provider value={{ user, loading, error, refreshUser }}>
      {children}
    </UserContext.Provider>
  );
}

export const useUser = () => {
  const context = useContext(UserContext);
  if (!context) {
    throw new Error('useUser must be used within UserProvider');
  }
  return context;
};