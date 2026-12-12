/**
 * Per-account budgets for guild actions taken outside the REST API (HUD `/guild` over the relay
 * and the Discord `/guild` command). They mirror the REST route limiters in
 * middleware/rateLimiter.ts (create 4, join/leave 8, officer actions 15 per minute), keyed by
 * account instead of IP because both surfaces are already authenticated.
 */
import { getRedisClient } from '../../config/redis';
import logger from '../../config/logger';

export type GuildActionBucket = 'create' | 'join' | 'manage';

export const GUILD_ACTION_LIMITS: Readonly<Record<GuildActionBucket, number>> = {
  create: 4,
  join: 8,
  manage: 15,
};
export const GUILD_ACTION_WINDOW_SECONDS = 60;
export const GUILD_ACTION_LIMITED_MESSAGE = 'Too many guild actions. Wait a minute and try again.';

/**
 * Count one action against the account's bucket; false once the bucket is spent for this
 * window. Fails open on a Redis error (a guild action is not worth blocking a player over).
 */
export async function consumeGuildAction(userId: string, bucket: GuildActionBucket, now = Date.now()): Promise<boolean> {
  try {
    const redis = await getRedisClient();
    const window = Math.floor(now / 1000 / GUILD_ACTION_WINDOW_SECONDS);
    const key = `guild:action-rl:${bucket}:${userId}:${window}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, GUILD_ACTION_WINDOW_SECONDS + 1);
    return count <= GUILD_ACTION_LIMITS[bucket];
  } catch (err) {
    logger.warn({ err, bucket }, '[guildActionRateLimit] Redis unavailable; allowing the action');
    return true;
  }
}
