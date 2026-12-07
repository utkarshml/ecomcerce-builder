'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/client';
import { Button, Card, Field, Input, Notice } from './ui';

const COPY = {
  login: {
    title: 'Sign in',
    intro: 'Team access to the store builder.',
    submit: 'Sign in',
    other: { text: 'New here?', label: 'Create an account', href: '/signup' },
  },
  signup: {
    title: 'Create a team account',
    intro: 'For team members who set up and look after client shops.',
    submit: 'Create account',
    other: { text: 'Already have an account?', label: 'Sign in', href: '/login' },
  },
};

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const copy = COPY[mode];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/auth/${mode}`, { body: { email, password } });
      router.push('/stores');
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto mt-16 w-full max-w-sm">
      <Card>
        <h1 className="text-xl font-semibold">{copy.title}</h1>
        <p className="mt-1 text-sm text-zinc-500">{copy.intro}</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="Email">
            <Input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Field label="Password" hint={mode === 'signup' ? 'At least 8 characters.' : undefined}>
            <Input
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              required
              minLength={mode === 'signup' ? 8 : undefined}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          {error ? <Notice tone="error">{error}</Notice> : null}
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? 'Please wait…' : copy.submit}
          </Button>
        </form>
      </Card>
      <p className="mt-4 text-center text-sm text-zinc-600">
        {copy.other.text}{' '}
        <Link href={copy.other.href} className="font-medium text-indigo-600 hover:underline">
          {copy.other.label}
        </Link>
      </p>
    </div>
  );
}
