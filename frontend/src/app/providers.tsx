'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { SnackbarProvider } from 'notistack';
import { UserProvider } from '@/hooks/useUser';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { queryClient } from '@/lib/queryClient';
import { SnackbarConfigurator } from '@/components/common/SnackbarConfigurator';
import { RealtimeProvider } from '@/components/providers/RealtimeProvider';
import { PublishNotificationsProvider } from '@/contexts/PublishNotificationsContext';
import { ConfirmProvider } from '@/hooks/useConfirm';
import { HelpProvider } from '@/components/help/HelpProvider';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SnackbarProvider
        maxSnack={5}
        autoHideDuration={4500}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <SnackbarConfigurator />
        <ThemeProvider>
          <UserProvider>
            <RealtimeProvider>
              <PublishNotificationsProvider>
                <ConfirmProvider>
                  <HelpProvider>
                    {children}
                  </HelpProvider>
                </ConfirmProvider>
              </PublishNotificationsProvider>
            </RealtimeProvider>
          </UserProvider>
        </ThemeProvider>
      </SnackbarProvider>
      {/* Only show devtools in development */}
      {process.env.NODE_ENV === 'development' && (
        <ReactQueryDevtools initialIsOpen={false} />
      )}
    </QueryClientProvider>
  );
}
