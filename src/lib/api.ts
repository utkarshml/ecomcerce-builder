import { NextResponse } from 'next/server';
import type { ZodType } from 'zod';
import { getCurrentUser, type User } from './auth';

export const ok = (data: unknown, status = 200) => NextResponse.json(data, { status });

export const fail = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status });

/** Parses a JSON body against a schema; the first problem becomes the error message. */
export async function parseBody<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<{ data: T } | { response: NextResponse }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { response: fail('The request body is not valid JSON.') };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { response: fail(issue?.message ?? 'Invalid request.') };
  }
  return { data: parsed.data };
}

/** Runs a route handler, turning thrown errors into a JSON error the UI can show. */
export async function handle(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    console.error('[builder]', error);
    return fail(error instanceof Error ? error.message : 'Something went wrong.', 500);
  }
}

/** Like `handle`, for routes that need a signed-in owner. */
export function handleAsUser(run: (user: User) => Promise<Response>): Promise<Response> {
  return handle(async () => {
    const user = await getCurrentUser();
    if (!user) return fail('Please sign in.', 401);
    return run(user);
  });
}
