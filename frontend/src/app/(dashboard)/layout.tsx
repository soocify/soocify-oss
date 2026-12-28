import type { Metadata } from 'next';
import { Suspense } from 'react';
import DashboardLayout from '@/components/layouts/DashboardLayout';

/** Behind sign-in; nothing here belongs in a search engine. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// One shell for every signed-in page, so moving between them keeps the sidebar
// and header mounted instead of rebuilding them (and refetching) on each click.
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={null}>
      <DashboardLayout>{children}</DashboardLayout>
    </Suspense>
  );
}
