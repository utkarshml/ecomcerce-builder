import { fail, handleAsUser } from '@/lib/api';
import { jobLogs, serviceLogs } from '@/lib/provision/runtime';

const NAME = /^store-[a-z0-9-]{3,40}$/;

/** Recent output of a store's backend (`?service=store-<slug>`) or setup job (`?job=…-setup`), as text. */
export function GET(request: Request) {
  return handleAsUser(async () => {
    const params = new URL(request.url).searchParams;
    const service = params.get('service');
    const job = params.get('job');
    let text: string;
    if (service && NAME.test(service)) text = await serviceLogs(service);
    else if (job && NAME.test(job)) text = await jobLogs(job);
    else return fail('Name a service or a job.');
    return new Response(text, {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  });
}
