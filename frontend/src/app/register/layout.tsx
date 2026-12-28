import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: "Create your account",
  description: "Create a Soocify account and start scheduling posts to every network from one calendar.",
  path: '/register',
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
