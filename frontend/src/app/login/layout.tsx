import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: "Sign in",
  description: "Sign in to your Soocify account.",
  path: '/login',
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
