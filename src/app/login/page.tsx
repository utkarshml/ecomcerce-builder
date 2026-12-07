import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/auth-form';
import { getCurrentUser } from '@/lib/auth';

export const metadata = { title: 'Sign in · Store Builder' };

export default async function LoginPage() {
  if (await getCurrentUser()) redirect('/stores');
  return <AuthForm mode="login" />;
}
