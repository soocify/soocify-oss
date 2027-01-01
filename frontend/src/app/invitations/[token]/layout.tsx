import type { ReactNode } from 'react';

export function generateStaticParams() {
  return [{ token: '_' }];
}

export default function InvitationDynamicLayout({ children }: { children: ReactNode }) {
  return children;
}
