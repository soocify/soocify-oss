import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: "Documentation",
  description: "How Soocify works, arranged by when you will need it: setting up, running it, administering it and building on it.",
  path: '/docs',
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
