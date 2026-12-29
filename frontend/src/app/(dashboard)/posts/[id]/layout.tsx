import type { ReactNode } from 'react';

export function generateStaticParams() {
  return [{ id: '_' }];
}

export default function PostDynamicLayout({ children }: { children: ReactNode }) {
  return children;
}
