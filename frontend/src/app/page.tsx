import { redirect } from 'next/navigation';

/** The self-hosted app has no marketing site: go straight to the product. */
export default function Home() {
  redirect('/dashboard');
}
