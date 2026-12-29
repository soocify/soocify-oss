import type { ReactNode } from 'react';

export function generateStaticParams() {
  return [{ clientId: '_' }];
}

export default function ClientDynamicLayout({ children }: { children: ReactNode }) {
  return children;
}
