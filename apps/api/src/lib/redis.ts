import Redis from 'ioredis';

// Redis is optional. With REDIS_URL set, background jobs run on a BullMQ queue and live SSE events
// are fanned out through pub/sub. Without it (or under test), jobs run in-process and SSE is a no-op.
const redisUrl = process.env.REDIS_URL;
const redisEnabled = process.env.NODE_ENV !== 'test' && !!redisUrl;

export const redisConnection = redisEnabled
  ? new Redis(redisUrl as string, { maxRetriesPerRequest: null })
  : (null as unknown as Redis);

export const redisSubscriber = redisEnabled
  ? new Redis(redisUrl as string, { maxRetriesPerRequest: null })
  : (null as unknown as Redis);

if (redisConnection) {
  redisConnection.on('error', (err) => {
    console.error('Redis connection error:', err);
  });
}

if (redisSubscriber) {
  redisSubscriber.on('error', (err) => {
    console.error('Redis subscriber error:', err);
  });
}
