import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Connect an app to Soocify',
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
