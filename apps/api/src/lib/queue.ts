import { Queue } from 'bullmq';
import { redisConnection } from './redis';
import { processJobInline } from '../worker';

// null when Redis is not configured (tests, or a deployment without a Redis instance).
export const jobsQueue: Queue | null =
  process.env.NODE_ENV !== 'test' && redisConnection
    ? new Queue('jobsQueue', { connection: redisConnection })
    : null;

interface JobOptions {
  attempts?: number;
  backoff?: { type?: string; delay?: number };
  [key: string]: unknown;
}

// Without a queue, retry in-process with exponential backoff (best effort; lost on restart).
function runInProcess(name: string, data: any, opts: JobOptions, attempt = 1) {
  processJobInline(name, data).catch((err) => {
    const maxAttempts = opts.attempts ?? 1;
    if (attempt < maxAttempts) {
      const delay = (opts.backoff?.delay ?? 5000) * 2 ** (attempt - 1);
      setTimeout(() => runInProcess(name, data, opts, attempt + 1), delay).unref();
    } else {
      console.error(`[Queue] Job ${name} failed after ${attempt} attempt(s):`, err?.message || err);
    }
  });
}

/**
 * Enqueue a background job.
 *  - test:           processed synchronously so assertions can follow immediately
 *  - Redis present:  added to the BullMQ queue (durable, retried by the worker)
 *  - no Redis:       processed in-process, fire-and-forget
 */
export async function enqueueJob(name: string, data: any, opts: JobOptions = {}) {
  if (process.env.NODE_ENV === 'test') {
    return await processJobInline(name, data);
  }

  if (!jobsQueue) {
    runInProcess(name, data, opts);
    return;
  }

  await jobsQueue.add(name, data, {
    removeOnComplete: true,
    removeOnFail: false,
    ...opts,
  } as any);
}
