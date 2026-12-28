'use client';

import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '@/services/api';
import { signOut, signedOutUrl } from '@/services/auth';

/**
 * Automatically signs the user out after a configurable period of inactivity.
 * The timeout is read from the user's security settings (session timeout, in
 * minutes) and reset on any user interaction. Runs invisibly inside the
 * authenticated layout.
 */
export default function InactivityLogout() {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutMsRef = useRef<number>(30 * 60 * 1000);

  const { data: securitySettings, isFetched } = useQuery({
    queryKey: ['securitySettings'],
    queryFn: async () => {
      const res = await api.getSecuritySettings();
      return res.data;
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  useEffect(() => {
    const minutes = Number(securitySettings?.sessionTimeoutMinutes);
    if (Number.isFinite(minutes) && minutes > 0) {
      timeoutMsRef.current = minutes * 60 * 1000;
    }
  }, [securitySettings]);

  useEffect(() => {
    if (!isFetched) return;

    const logout = () => {
      signOut();
      // Full navigation, not router.push: the apex origin has to load so it can
      // clear its own storage.
      window.location.href = signedOutUrl();
    };

    const resetTimer = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(logout, timeoutMsRef.current);
    };

    const activityEvents = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];
    activityEvents.forEach((e) => window.addEventListener(e, resetTimer, { passive: true }));
    resetTimer();

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      activityEvents.forEach((e) => window.removeEventListener(e, resetTimer));
    };
  }, [isFetched, securitySettings?.sessionTimeoutMinutes]);

  return null;
}
