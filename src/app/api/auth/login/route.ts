import { z } from 'zod';
import { fail, handle, ok, parseBody } from '@/lib/api';
import { findUserByCredentials, startSession } from '@/lib/auth';

const schema = z.object({
  email: z.email('Enter a valid email address.'),
  password: z.string().min(1, 'Enter your password.'),
});

export function POST(request: Request) {
  return handle(async () => {
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;

    const user = await findUserByCredentials(body.data.email, body.data.password);
    if (!user) return fail('Wrong email or password.', 401);
    await startSession(user.id);
    return ok({ email: user.email });
  });
}
