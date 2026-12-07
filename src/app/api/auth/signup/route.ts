import { z } from 'zod';
import { fail, handle, ok, parseBody } from '@/lib/api';
import { createUser, signupProblem, startSession } from '@/lib/auth';

const schema = z.object({
  email: z.email('Enter a valid email address.'),
  password: z.string().min(8, 'Use at least 8 characters for the password.').max(200),
});

export function POST(request: Request) {
  return handle(async () => {
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;

    const problem = signupProblem(body.data.email);
    if (problem) return fail(problem, 403);

    const user = await createUser(body.data.email, body.data.password);
    if (!user) return fail('An account with this email already exists. Sign in instead.', 409);
    await startSession(user.id);
    return ok({ email: user.email });
  });
}
