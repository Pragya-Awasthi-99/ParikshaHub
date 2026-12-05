import Redis from 'ioredis';

export function createRedisClient(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    lazyConnect: true,
    enableReadyCheck: true,
  });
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
