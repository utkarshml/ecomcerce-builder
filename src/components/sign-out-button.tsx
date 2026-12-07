'use client';

import { LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client';
import { Button } from './ui';

export function SignOutButton() {
  const router = useRouter();

  async function signOut() {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.push('/login');
    router.refresh();
  }

  return (
    <Button variant="ghost" onClick={signOut} className="h-9 px-3">
      <LogOut className="size-4" aria-hidden />
      Sign out
    </Button>
  );
}
