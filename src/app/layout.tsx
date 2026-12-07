import type { Metadata } from 'next';
import Link from 'next/link';
import { Store } from 'lucide-react';
import { SignOutButton } from '@/components/sign-out-button';
import { Card } from '@/components/ui';
import { getCurrentUser, type User } from '@/lib/auth';
import './globals.css';

export const metadata: Metadata = {
  title: 'Store Builder',
  description: 'Internal tool for setting up and running client shops.',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let user: User | null = null;
  let setupProblem: string | null = null;
  try {
    user = await getCurrentUser();
  } catch (error) {
    // Usually a missing or unreachable BUILDER_DATABASE_URL: say so instead of a blank error page.
    setupProblem = error instanceof Error ? error.message : String(error);
  }

  return (
    <html lang="en">
      <body className="min-h-screen font-sans">
        <header className="border-b border-zinc-200 bg-white">
          <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-4">
            <div className="flex items-center gap-6">
              <Link href="/" className="flex items-center gap-2 font-semibold">
                <Store className="size-5 text-indigo-600" aria-hidden />
                Store Builder
              </Link>
              {user ? (
                <nav className="flex items-center gap-4 text-sm text-zinc-600">
                  <Link href="/stores" className="hover:text-zinc-900">
                    Stores
                  </Link>
                  <Link href="/releases" className="hover:text-zinc-900">
                    Releases
                  </Link>
                  <Link href="/databases" className="hover:text-zinc-900">
                    Databases
                  </Link>
                </nav>
              ) : null}
            </div>
            {user ? (
              <div className="flex items-center gap-2 text-sm text-zinc-600">
                <span className="hidden sm:inline">{user.email}</span>
                <SignOutButton />
              </div>
            ) : null}
          </div>
        </header>
        <main className="mx-auto max-w-4xl px-4 py-8">
          {setupProblem ? (
            <Card>
              <h1 className="text-lg font-semibold">The builder is not set up yet</h1>
              <p className="mt-2 text-sm leading-6 text-zinc-600">
                It could not reach its own database. Copy{' '}
                <code className="font-mono text-xs">apps/builder/.env.example</code> to{' '}
                <code className="font-mono text-xs">.env.local</code>, fill it in and restart.
              </p>
              <p className="mt-3 rounded-lg bg-zinc-100 px-3 py-2 font-mono text-xs break-words text-zinc-700">
                {setupProblem}
              </p>
            </Card>
          ) : (
            children
          )}
        </main>
      </body>
    </html>
  );
}
