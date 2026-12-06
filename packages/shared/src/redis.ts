import Redis, { type RedisOptions } from 'ioredis';

export type RedisClient = Redis;

export function createRedisClient(url: string): Redis {
  const isTls = url.trim().toLowerCase().startsWith('rediss://');
  const options: RedisOptions = {
    maxRetriesPerRequest: 3,
    lazyConnect: true,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 200, 3000),
    ...(isTls ? { tls: { rejectUnauthorized: true } } : {}),
  };
  return new Redis(url, options);
}

export async function checkRedisReady(client: Redis): Promise<boolean> {
  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    const res = await client.ping();
    return res === 'PONG';
  } catch {
    return false;
  }
}
