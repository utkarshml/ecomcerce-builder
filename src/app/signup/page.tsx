import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/auth-form';
import { getCurrentUser } from '@/lib/auth';

export const metadata = { title: 'Create account · Store Builder' };

export default async function SignupPage() {
  if (await getCurrentUser()) redirect('/stores');
  return <AuthForm mode="signup" />;
}
