import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: "API for developers",
  description: "Create posts, queue them, list what is scheduled and shorten links from your own code, with an API key you issue yourself.",
  path: '/api',
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
