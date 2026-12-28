'use client';

import { useEffect, useState } from 'react';


/**
 * InvisibleLoader Component
 * Shows a subtle loading indicator only if the request takes longer than 200ms
 * This prevents loading flashes for fast requests while providing feedback for slow ones
 */

interface InvisibleLoaderProps {
  show: boolean;
  delay?: number; // Delay in ms before showing the loader (default: 200ms)
}

export function InvisibleLoader({ show, delay = 200 }: InvisibleLoaderProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let timer: NodeJS.Timeout;

    if (show) {
      // Only show loader if request takes longer than the delay
      timer = setTimeout(() => setVisible(true), delay);
    } else {
      setVisible(false);
    }

    return () => {
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [show, delay]);

  if (!visible) return null;

  return (
    <div className="fixed inset-x-0 top-0 z-[2000] h-0.5 bg-transparent">
      {/* An indeterminate bar: the request has no measurable progress, so a
          moving stripe is the honest signal that something is happening. */}
      <div className="h-full w-1/3 animate-[loader_1.2s_ease-in-out_infinite] bg-brand" />
    </div>
  );
}

/**
 * Hook to track loading state across multiple queries
 * Usage:
 *   const isLoading = useGlobalLoadingState();
 *   return <InvisibleLoader show={isLoading} />
 */
export function useGlobalLoadingState(): boolean {
  // This would integrate with React Query's global loading state
  // For now, returning false - implement based on your needs
  return false;
}
