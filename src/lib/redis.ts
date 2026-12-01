import Redis from 'ioredis';

const globalForRedis = globalThis as unknown as { redis?: Redis };

// Without the offline queue a Redis outage fails each command at once instead of stalling requests.
const createRedis = () => {
  const client = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  client.on('error', (error) => console.error('Redis connection error:', error.message));
  return client;
};

export const redis = globalForRedis.redis || createRedis();

if (process.env.NODE_ENV !== 'production') {
  globalForRedis.redis = redis;
}

const GENERATION_KEY = 'erp:cache:generation';

// Every cached value is keyed by the current generation, so one INCR retires the whole cache.
const generationKey = async (key: string) => `${key}@${(await redis.get(GENERATION_KEY)) ?? '0'}`;

export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const cachedData = await redis.get(await generationKey(key));
    if (cachedData) {
      return JSON.parse(cachedData) as T;
    }
  } catch (error) {
    console.error(`Redis Get Error (Key: ${key}):`, error);
  }
  return null;
}

export async function cacheSet(key: string, data: unknown, ttlSeconds: number = 3600): Promise<void> {
  try {
    await redis.set(await generationKey(key), JSON.stringify(data), 'EX', ttlSeconds);
  } catch (error) {
    console.error(`Redis Set Error (Key: ${key}):`, error);
  }
}

const bumpGeneration = () =>
  redis.incr(GENERATION_KEY).catch((error) => console.error('Redis invalidate error:', error));

// Call after any committed write. The second bump retires values that a read started before the
// write cached after the first bump.
// ponytail: whole-cache invalidation, per-namespace generations if hit rate ever matters.
export async function invalidateCaches(): Promise<void> {
  await bumpGeneration();
  setTimeout(bumpGeneration, 2000).unref?.();
}

export async function consumeRateLimit(key: string, limit: number, ttlSeconds: number) {
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, ttlSeconds);
    }

    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      resetAfterSeconds: await redis.ttl(key),
    };
  } catch (error) {
    console.error('Redis rate limit error:', error);
    return { allowed: true, remaining: limit, resetAfterSeconds: ttlSeconds };
  }
}
